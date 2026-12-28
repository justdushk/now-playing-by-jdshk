import { useEffect, useState } from 'react';
import { resolveCustomImageUrl } from '../services/customCoverStorage';
import type { WidgetSettings } from '../types/music';

type CustomImageSetting = 'cover' | 'vinyl' | 'background';

export function useCustomImageUrl(
  settings: WidgetSettings,
  imageSetting: CustomImageSetting,
  updateSettings: (patch: Partial<WidgetSettings>) => void,
) {
  const isEnabled = imageSetting === 'cover'
    ? settings.coverMode === 'custom'
    : imageSetting === 'vinyl'
      ? settings.vinylTextureMode === 'custom'
      : settings.backgroundMode === 'image';
  const imageId = imageSetting === 'cover'
    ? settings.customCoverId
    : imageSetting === 'vinyl'
      ? settings.customVinylId
      : settings.customBackgroundId;
  const [imageUrl, setImageUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setImageUrl(null);

    if (!isEnabled || !imageId) return;

    void resolveCustomImageUrl(imageId)
      .then((url) => {
        if (!active) {
          if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
          return;
        }
        if (!url) {
          updateSettings(imageSetting === 'cover'
            ? { coverMode: 'track', customCoverId: null, customCoverMimeType: null }
            : imageSetting === 'vinyl'
              ? { vinylTextureMode: 'default', customVinylId: null, customVinylMimeType: null }
              : { backgroundMode: 'default', customBackgroundId: null, customBackgroundMimeType: null });
          return;
        }
        if (url.startsWith('blob:')) objectUrl = url;
        setImageUrl(url);
      })
      .catch((error: unknown) => {
        console.error(`Failed to resolve custom ${imageSetting} image:`, error);
        if (active) {
          updateSettings(imageSetting === 'cover'
            ? { coverMode: 'track', customCoverId: null, customCoverMimeType: null }
            : imageSetting === 'vinyl'
              ? { vinylTextureMode: 'default', customVinylId: null, customVinylMimeType: null }
              : { backgroundMode: 'default', customBackgroundId: null, customBackgroundMimeType: null });
        }
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [imageId, imageSetting, isEnabled, updateSettings]);

  return imageUrl;
}
