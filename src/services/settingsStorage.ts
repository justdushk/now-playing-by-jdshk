import {
  DEFAULT_WIDGET_SETTINGS,
  VINYL_COLOR_OPTIONS,
  type WidgetSettings,
} from '../types/music';

const STORAGE_KEY = 'now-playing:widget-settings:v1';

const VALID_VINYL_COLORS = new Set(VINYL_COLOR_OPTIONS.map((option) => option.id));
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

export function loadWidgetSettings(): WidgetSettings {
  if (typeof window === 'undefined') {
    return DEFAULT_WIDGET_SETTINGS;
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return DEFAULT_WIDGET_SETTINGS;
    }

    const parsed = JSON.parse(raw) as Partial<WidgetSettings>;

    return {
      language: parsed.language === 'ru' || parsed.language === 'en' ? parsed.language : DEFAULT_WIDGET_SETTINGS.language,
      alwaysOnTop: parsed.alwaysOnTop === true,
      clickThrough: parsed.clickThrough === true,
      coverMode: parsed.coverMode === 'custom' && typeof parsed.customCoverId === 'string'
        ? 'custom'
        : DEFAULT_WIDGET_SETTINGS.coverMode,
      customCoverId:
        parsed.coverMode === 'custom' && typeof parsed.customCoverId === 'string'
          ? parsed.customCoverId
          : DEFAULT_WIDGET_SETTINGS.customCoverId,
      customCoverMimeType:
        parsed.customCoverMimeType === 'image/png' ||
        parsed.customCoverMimeType === 'image/jpeg' ||
        parsed.customCoverMimeType === 'image/webp' ||
        parsed.customCoverMimeType === 'image/gif'
          ? parsed.customCoverMimeType
          : null,
      vinylTextureMode:
        parsed.vinylTextureMode === 'custom' && typeof parsed.customVinylId === 'string'
          ? 'custom'
          : DEFAULT_WIDGET_SETTINGS.vinylTextureMode,
      customVinylId:
        parsed.vinylTextureMode === 'custom' && typeof parsed.customVinylId === 'string'
          ? parsed.customVinylId
          : DEFAULT_WIDGET_SETTINGS.customVinylId,
      customVinylMimeType:
        parsed.customVinylMimeType === 'image/png' ||
        parsed.customVinylMimeType === 'image/jpeg' ||
        parsed.customVinylMimeType === 'image/webp' ||
        parsed.customVinylMimeType === 'image/gif'
          ? parsed.customVinylMimeType
          : null,
      backgroundMode:
        (parsed.backgroundMode === 'solid' ||
          parsed.backgroundMode === 'gradient' ||
          parsed.backgroundMode === 'image') &&
        (parsed.backgroundMode !== 'image' || typeof parsed.customBackgroundId === 'string')
          ? parsed.backgroundMode
          : DEFAULT_WIDGET_SETTINGS.backgroundMode,
      backgroundColor:
        typeof parsed.backgroundColor === 'string' && HEX_COLOR_PATTERN.test(parsed.backgroundColor)
          ? parsed.backgroundColor
          : DEFAULT_WIDGET_SETTINGS.backgroundColor,
      backgroundGradientFrom:
        typeof parsed.backgroundGradientFrom === 'string' && HEX_COLOR_PATTERN.test(parsed.backgroundGradientFrom)
          ? parsed.backgroundGradientFrom
          : DEFAULT_WIDGET_SETTINGS.backgroundGradientFrom,
      backgroundGradientTo:
        typeof parsed.backgroundGradientTo === 'string' && HEX_COLOR_PATTERN.test(parsed.backgroundGradientTo)
          ? parsed.backgroundGradientTo
          : DEFAULT_WIDGET_SETTINGS.backgroundGradientTo,
      backgroundGradientDirection:
        parsed.backgroundGradientDirection === 'left-to-right' ||
        parsed.backgroundGradientDirection === 'top-to-bottom' ||
        parsed.backgroundGradientDirection === 'diagonal'
          ? parsed.backgroundGradientDirection
          : DEFAULT_WIDGET_SETTINGS.backgroundGradientDirection,
      backgroundOpacity:
        typeof parsed.backgroundOpacity === 'number' &&
        Number.isFinite(parsed.backgroundOpacity) &&
        parsed.backgroundOpacity >= 0 &&
        parsed.backgroundOpacity <= 100
          ? parsed.backgroundOpacity
          : DEFAULT_WIDGET_SETTINGS.backgroundOpacity,
      backgroundImageDim:
        typeof parsed.backgroundImageDim === 'number' &&
        Number.isFinite(parsed.backgroundImageDim) &&
        parsed.backgroundImageDim >= 0 &&
        parsed.backgroundImageDim <= 100
          ? parsed.backgroundImageDim
          : DEFAULT_WIDGET_SETTINGS.backgroundImageDim,
      customBackgroundId:
        parsed.backgroundMode === 'image' && typeof parsed.customBackgroundId === 'string'
          ? parsed.customBackgroundId
          : DEFAULT_WIDGET_SETTINGS.customBackgroundId,
      customBackgroundMimeType:
        parsed.customBackgroundMimeType === 'image/png' ||
        parsed.customBackgroundMimeType === 'image/jpeg' ||
        parsed.customBackgroundMimeType === 'image/webp' ||
        parsed.customBackgroundMimeType === 'image/gif'
          ? parsed.customBackgroundMimeType
          : null,
      mode:
        parsed.mode === 'persistent' || parsed.mode === 'notification'
          ? parsed.mode
          : DEFAULT_WIDGET_SETTINGS.mode,
      vinylPosition:
        parsed.vinylPosition === 'left' || parsed.vinylPosition === 'right'
          ? parsed.vinylPosition
          : DEFAULT_WIDGET_SETTINGS.vinylPosition,
      vinylColor:
        parsed.vinylColor && VALID_VINYL_COLORS.has(parsed.vinylColor)
          ? parsed.vinylColor
          : DEFAULT_WIDGET_SETTINGS.vinylColor,
      rotationSpeed:
        typeof parsed.rotationSpeed === 'number' &&
        parsed.rotationSpeed >= 0.3 &&
        parsed.rotationSpeed <= 2.5
          ? parsed.rotationSpeed
          : DEFAULT_WIDGET_SETTINGS.rotationSpeed,
      notificationDurationSeconds:
        typeof parsed.notificationDurationSeconds === 'number' &&
        parsed.notificationDurationSeconds >= 2 &&
        parsed.notificationDurationSeconds <= 15
          ? parsed.notificationDurationSeconds
          : DEFAULT_WIDGET_SETTINGS.notificationDurationSeconds,
      showInlineControls:
        typeof parsed.showInlineControls === 'boolean'
          ? parsed.showInlineControls
          : DEFAULT_WIDGET_SETTINGS.showInlineControls,
      widgetSize:
        parsed.widgetSize === 'compact' ||
        parsed.widgetSize === 'standard' ||
        parsed.widgetSize === 'large'
          ? parsed.widgetSize
          : DEFAULT_WIDGET_SETTINGS.widgetSize,
      widgetScale:
        typeof parsed.widgetScale === 'number' &&
        parsed.widgetScale >= 0.75 &&
        parsed.widgetScale <= 1.25 &&
        Number.isFinite(parsed.widgetScale)
          ? parsed.widgetScale
          : DEFAULT_WIDGET_SETTINGS.widgetScale,
      vinylProtrusion:
        typeof parsed.vinylProtrusion === 'number' &&
        parsed.vinylProtrusion >= 0.25 &&
        parsed.vinylProtrusion <= 0.8 &&
        Number.isFinite(parsed.vinylProtrusion)
          ? parsed.vinylProtrusion
          : DEFAULT_WIDGET_SETTINGS.vinylProtrusion,
    };
  } catch {
    return DEFAULT_WIDGET_SETTINGS;
  }
}

export function saveWidgetSettings(settings: WidgetSettings): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private-mode failures cleanly
  }
}

export function resetWidgetSettings(): WidgetSettings {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage failures
    }
  }
  return DEFAULT_WIDGET_SETTINGS;
}
