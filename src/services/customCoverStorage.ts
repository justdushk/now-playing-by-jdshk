import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type { CustomCoverMimeType } from '../types/music';
import { validateGifAnimation } from './gifValidation';

const MAX_COVER_BYTES = 100 * 1024 * 1024;
const MAX_GIF_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 16_384;
const MAX_IMAGE_PIXELS = 100_000_000;
const DATABASE_NAME = 'now-playing-custom-covers';
const STORE_NAME = 'covers';

export interface StoredCustomImage {
  id: string;
  mimeType: CustomCoverMimeType;
}

export type StoredCustomCover = StoredCustomImage;

export type CustomImageKind = 'cover' | 'vinyl' | 'background';

interface BrowserCoverRecord {
  id: string;
  blob: Blob;
}

function openCoverDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open cover storage.'));
  });
}

function transact<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openCoverDatabase().then((database) => new Promise<T>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode);
    const request = operation(transaction.objectStore(STORE_NAME));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Cover storage operation failed.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Cover storage operation was aborted.'));
    transaction.oncomplete = () => database.close();
  }));
}

function detectImageMimeType(bytes: Uint8Array): CustomCoverMimeType | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (
    bytes.length >= 6 &&
    (String.fromCharCode(...bytes.slice(0, 6)) === 'GIF87a' ||
      String.fromCharCode(...bytes.slice(0, 6)) === 'GIF89a')
  ) {
    return 'image/gif';
  }
  return null;
}

async function validateBrowserImage(file: File): Promise<{ blob: Blob; mimeType: CustomCoverMimeType }> {
  const mayBeGif = file.type === 'image/gif' || /\.gif$/i.test(file.name);
  if (mayBeGif && file.size > MAX_GIF_BYTES) {
    throw new Error('GIF files must not exceed 20 MB.');
  }
  if (file.size === 0 || file.size > MAX_COVER_BYTES) {
    throw new Error('Choose a PNG, JPG, WebP or GIF image no larger than its supported limit.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mimeType = detectImageMimeType(bytes);
  if (!mimeType) throw new Error('Choose a valid PNG, JPG/JPEG, WebP or GIF image.');

  if (mimeType === 'image/gif') {
    if (file.size > MAX_GIF_BYTES) throw new Error('GIF files must not exceed 20 MB.');
    validateGifAnimation(bytes);
    return { blob: new Blob([bytes], { type: mimeType }), mimeType };
  }

  const blob = new Blob([bytes], { type: mimeType });
  let decoded: ImageBitmap;
  try {
    decoded = await createImageBitmap(blob);
  } catch {
    throw new Error('The selected image is damaged or cannot be decoded.');
  }
  const validDimensions =
    decoded.width > 0 &&
    decoded.height > 0 &&
    decoded.width <= MAX_IMAGE_DIMENSION &&
    decoded.height <= MAX_IMAGE_DIMENSION &&
    decoded.width * decoded.height <= MAX_IMAGE_PIXELS;
  decoded.close();
  if (!validDimensions) throw new Error('Image dimensions must not exceed 16,384 × 16,384 pixels.');
  return { blob, mimeType };
}

export async function chooseAndStoreNativeImage(
  kind: CustomImageKind,
): Promise<StoredCustomImage | null> {
  const selectedPath = await open({
    multiple: false,
    directory: false,
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
  });
  if (!selectedPath || Array.isArray(selectedPath)) return null;
  return invoke<StoredCustomImage>('import_custom_image', { sourcePath: selectedPath, kind });
}

export async function storeBrowserImage(
  file: File,
  kind: CustomImageKind,
): Promise<StoredCustomImage> {
  const { blob, mimeType } = await validateBrowserImage(file);
  const id = kind === 'cover'
    ? `browser-${crypto.randomUUID()}`
    : `browser-${kind}-${crypto.randomUUID()}`;
  await transact<IDBValidKey>('readwrite', (store) => store.put({ id, blob } satisfies BrowserCoverRecord));
  return { id, mimeType };
}

export async function resolveCustomImageUrl(id: string): Promise<string | null> {
  if (isTauri()) {
    const filePath = await invoke<string | null>('resolve_custom_image', { id });
    return filePath ? convertFileSrc(filePath) : null;
  }
  const record = await transact<BrowserCoverRecord | undefined>('readonly', (store) => store.get(id));
  return record?.blob ? URL.createObjectURL(record.blob) : null;
}

export async function deleteCustomImage(id: string): Promise<void> {
  if (isTauri()) {
    await invoke('delete_custom_image', { id });
    return;
  }
  await transact<undefined>('readwrite', (store) => store.delete(id));
}

// Keep the existing cover API stable while both cover types use the same store.
export const chooseAndStoreNativeCover = () => chooseAndStoreNativeImage('cover');
export const storeBrowserCover = (file: File) => storeBrowserImage(file, 'cover');
export const resolveCustomCoverUrl = resolveCustomImageUrl;
export const deleteCustomCover = deleteCustomImage;

