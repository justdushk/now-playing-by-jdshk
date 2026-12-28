const MAX_GIF_DIMENSION = 1_200;
const MAX_GIF_FRAMES = 120;
const MAX_GIF_FRAME_PIXELS = 40_000_000;
const MAX_GIF_BYTES = 20 * 1024 * 1024;

/** Validates every GIF image block while holding at most one decoded frame at a time. */
export function validateGifAnimation(bytes: Uint8Array): void {
  if (bytes.length > MAX_GIF_BYTES) throw new Error('GIF files must not exceed 20 MB.');
  if (bytes.length < 14 || !isGifHeader(bytes)) {
    throw new Error('The selected GIF is damaged or has an invalid header.');
  }

  const canvasWidth = readUint16(bytes, 6);
  const canvasHeight = readUint16(bytes, 8);
  if (canvasWidth < 1 || canvasHeight < 1 || canvasWidth > MAX_GIF_DIMENSION || canvasHeight > MAX_GIF_DIMENSION) {
    throw new Error('GIF dimensions must not exceed 1,200 × 1,200 pixels.');
  }

  let offset = 13;
  const screenPacked = bytes[10];
  let globalPaletteSize = 0;
  if (screenPacked & 0x80) {
    globalPaletteSize = paletteSizeFromPacked(screenPacked);
    offset = skipBytes(bytes, offset, globalPaletteSize * 3);
  }

  let frameCount = 0;
  let totalFramePixels = 0;
  let foundTrailer = false;

  while (offset < bytes.length) {
    const marker = bytes[offset++];
    if (marker === 0x3b) {
      foundTrailer = true;
      break;
    }

    if (marker === 0x21) {
      const label = readByte(bytes, offset++);
      if (label === 0xf9) {
        if (readByte(bytes, offset) !== 4 || readByte(bytes, offset + 5) !== 0) throw damagedGif();
        offset += 6;
      } else {
        offset = skipSubBlocks(bytes, offset);
      }
      continue;
    }

    if (marker !== 0x2c) throw damagedGif();
    if (offset + 9 > bytes.length) throw damagedGif();

    const left = readUint16(bytes, offset);
    const top = readUint16(bytes, offset + 2);
    const frameWidth = readUint16(bytes, offset + 4);
    const frameHeight = readUint16(bytes, offset + 6);
    const framePacked = bytes[offset + 8];
    offset += 9;

    if (
      frameWidth < 1 || frameHeight < 1 ||
      frameWidth > MAX_GIF_DIMENSION || frameHeight > MAX_GIF_DIMENSION ||
      left + frameWidth > canvasWidth || top + frameHeight > canvasHeight
    ) {
      throw new Error('GIF frame dimensions exceed the 1,200 × 1,200 pixel limit.');
    }

    let paletteSize = globalPaletteSize;
    if (framePacked & 0x80) {
      paletteSize = paletteSizeFromPacked(framePacked);
      offset = skipBytes(bytes, offset, paletteSize * 3);
    }
    if (paletteSize === 0) throw damagedGif();

    const minimumCodeSize = readByte(bytes, offset++);
    if (minimumCodeSize < 2 || minimumCodeSize > 8) throw damagedGif();
    const compressed = readSubBlocks(bytes, offset);
    offset = compressed.nextOffset;

    frameCount += 1;
    if (frameCount > MAX_GIF_FRAMES) {
      throw new Error('GIFs can contain no more than 120 frames.');
    }
    totalFramePixels += canvasWidth * canvasHeight;
    if (totalFramePixels > MAX_GIF_FRAME_PIXELS) {
      throw new Error('GIF animation exceeds the 40 million decoded-pixel limit.');
    }

    decodeGifLzw(compressed.bytes, minimumCodeSize, paletteSize, frameWidth * frameHeight);
  }

  if (!foundTrailer || frameCount === 0 || offset !== bytes.length) throw damagedGif();
}

function decodeGifLzw(
  data: Uint8Array,
  minimumCodeSize: number,
  paletteSize: number,
  expectedPixels: number,
): void {
  const clearCode = 1 << minimumCodeSize;
  const endCode = clearCode + 1;
  const prefix = new Int16Array(4096);
  const suffix = new Uint8Array(4096);
  const stack = new Uint8Array(4097);
  let bitOffset = 0;
  let codeSize = minimumCodeSize + 1;
  let nextCode = endCode + 1;
  let previousCode = -1;
  let pixelCount = 0;

  const readCode = (): number | null => {
    if (bitOffset + codeSize > data.length * 8) return null;
    let code = 0;
    for (let bit = 0; bit < codeSize; bit += 1) {
      code |= ((data[(bitOffset + bit) >> 3] >> ((bitOffset + bit) & 7)) & 1) << bit;
    }
    bitOffset += codeSize;
    return code;
  };

  const addPixels = (count: number, firstPixel: number) => {
    if (firstPixel >= paletteSize || pixelCount + count > expectedPixels) throw damagedGif();
    pixelCount += count;
  };

  while (true) {
    const code = readCode();
    if (code === null) throw damagedGif();

    if (code === clearCode) {
      codeSize = minimumCodeSize + 1;
      nextCode = endCode + 1;
      previousCode = -1;
      continue;
    }
    if (code === endCode) {
      if (pixelCount !== expectedPixels) throw damagedGif();
      return;
    }

    if (previousCode === -1) {
      if (code >= clearCode) throw damagedGif();
      addPixels(1, code);
      previousCode = code;
      continue;
    }

    const specialNextCode = code === nextCode;
    if (code > nextCode || (code === nextCode && nextCode >= 4096)) throw damagedGif();
    let stackLength = 0;
    let currentCode = specialNextCode ? previousCode : code;

    while (currentCode >= clearCode) {
      if (currentCode >= nextCode || stackLength >= 4096) throw damagedGif();
      const pixel = suffix[currentCode];
      if (pixel >= paletteSize) throw damagedGif();
      stack[stackLength++] = pixel;
      currentCode = prefix[currentCode];
    }
    if (currentCode < 0 || currentCode >= clearCode || stackLength >= 4096) throw damagedGif();
    const firstPixel = currentCode;
    stack[stackLength++] = firstPixel;
    addPixels(stackLength + (specialNextCode ? 1 : 0), firstPixel);

    if (nextCode < 4096) {
      prefix[nextCode] = previousCode;
      suffix[nextCode] = firstPixel;
      nextCode += 1;
      if (nextCode === (1 << codeSize) && codeSize < 12) codeSize += 1;
    }
    previousCode = code;
  }
}

function isGifHeader(bytes: Uint8Array): boolean {
  return String.fromCharCode(...bytes.subarray(0, 6)) === 'GIF87a' ||
    String.fromCharCode(...bytes.subarray(0, 6)) === 'GIF89a';
}

function paletteSizeFromPacked(packed: number): number {
  return 1 << ((packed & 0x07) + 1);
}

function readUint16(bytes: Uint8Array, offset: number): number {
  if (offset + 1 >= bytes.length) throw damagedGif();
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readByte(bytes: Uint8Array, offset: number): number {
  if (offset >= bytes.length) throw damagedGif();
  return bytes[offset];
}

function skipBytes(bytes: Uint8Array, offset: number, length: number): number {
  if (length < 0 || offset + length > bytes.length) throw damagedGif();
  return offset + length;
}

function skipSubBlocks(bytes: Uint8Array, offset: number): number {
  while (true) {
    const size = readByte(bytes, offset++);
    if (size === 0) return offset;
    offset = skipBytes(bytes, offset, size);
  }
}

function readSubBlocks(bytes: Uint8Array, offset: number): { bytes: Uint8Array; nextOffset: number } {
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const size = readByte(bytes, offset++);
    if (size === 0) break;
    const end = skipBytes(bytes, offset, size);
    chunks.push(bytes.subarray(offset, end));
    length += size;
    offset = end;
  }

  const result = new Uint8Array(length);
  let targetOffset = 0;
  for (const chunk of chunks) {
    result.set(chunk, targetOffset);
    targetOffset += chunk.length;
  }
  return { bytes: result, nextOffset: offset };
}

function damagedGif(): Error {
  return new Error('The selected GIF is damaged or contains an invalid frame.');
}
