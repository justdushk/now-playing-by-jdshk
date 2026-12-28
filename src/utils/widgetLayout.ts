import type { WidgetSizePreset } from '../types/music';

export interface HorizontalSizeMetrics {
  coverPx: number;
  vinylPx: number;
  columnGapPx: number;
  infoWidthPx: number;
  cardPaddingPx: number;
  titleClass: string;
  subtitleClass: string;
  timeClass: string;
  playButtonClass: string;
  playIconClass: string;
  skipButtonClass: string;
  skipIconClass: string;
}

export interface WidgetLayout {
  dims: HorizontalSizeMetrics;
  protrusionPx: number;
  stageWidthPx: number;
  cardWidthPx: number;
  cardHeightPx: number;
}

export const SIZE_DIMENSIONS: Record<WidgetSizePreset, HorizontalSizeMetrics> = {
  compact: {
    coverPx: 116,
    vinylPx: 108,
    columnGapPx: 16,
    infoWidthPx: 204,
    cardPaddingPx: 16,
    titleClass: 'text-[13.5px] leading-tight',
    subtitleClass: 'text-[11.5px] leading-tight',
    timeClass: 'text-[10px]',
    playButtonClass: 'w-7 h-7',
    playIconClass: 'w-3 h-3',
    skipButtonClass: 'p-1.5',
    skipIconClass: 'w-3 h-3',
  },
  standard: {
    coverPx: 140,
    vinylPx: 130,
    columnGapPx: 20,
    infoWidthPx: 236,
    cardPaddingPx: 20,
    titleClass: 'text-[15px] leading-snug',
    subtitleClass: 'text-[12.5px] leading-snug',
    timeClass: 'text-[11px]',
    playButtonClass: 'w-8 h-8',
    playIconClass: 'w-3.5 h-3.5',
    skipButtonClass: 'p-1.5',
    skipIconClass: 'w-3.5 h-3.5',
  },
  large: {
    coverPx: 164,
    vinylPx: 152,
    columnGapPx: 24,
    infoWidthPx: 268,
    cardPaddingPx: 22,
    titleClass: 'text-[16.5px] leading-snug',
    subtitleClass: 'text-[13.5px] leading-snug',
    timeClass: 'text-[11.5px]',
    playButtonClass: 'w-9 h-9',
    playIconClass: 'w-4 h-4',
    skipButtonClass: 'p-2',
    skipIconClass: 'w-4 h-4',
  },
};

export function getWidgetLayout(
  sizePreset: WidgetSizePreset,
  vinylProtrusion: number,
): WidgetLayout {
  const dims = SIZE_DIMENSIONS[sizePreset];
  const protrusionPx = dims.vinylPx * vinylProtrusion;
  const stageWidthPx = dims.coverPx + protrusionPx;

  return {
    dims,
    protrusionPx,
    stageWidthPx,
    cardWidthPx:
      dims.cardPaddingPx * 2 + stageWidthPx + dims.columnGapPx + dims.infoWidthPx,
    cardHeightPx: dims.coverPx + dims.cardPaddingPx * 2,
  };
}
