import { useState } from 'react';
import { ImagePlus, RotateCcw, Trash2 } from 'lucide-react';
import {
  VINYL_COLOR_OPTIONS,
  type VinylColorPresetId,
  type VinylPosition,
  type WidgetDisplayMode,
  type WidgetSettings,
  type WidgetSizePreset,
} from '../../types/music';
import { t } from '../../i18n';

interface SettingsPanelProps {
  settings: WidgetSettings;
  onUpdateSettings: (patch: Partial<WidgetSettings>) => void;
  onResetSettings: () => void;
  storageDescription?: string;
  onChooseCustomCover?: (file?: File) => void;
  onRemoveCustomCover?: () => void;
  onChooseCustomVinyl?: (file?: File) => void;
  onRemoveCustomVinyl?: () => void;
  onChooseCustomBackground?: (file?: File) => void;
  onRemoveCustomBackground?: () => void;
  isNative?: boolean;
  coverBusy?: boolean;
  coverError?: string | null;
  vinylBusy?: boolean;
  vinylError?: string | null;
  backgroundBusy?: boolean;
  backgroundError?: string | null;
  clickThroughAvailable?: boolean;
  /** Omitted where launching at startup is not possible, such as the browser preview. */
  launchAtStartup?: boolean;
  onLaunchAtStartupChange?: (enabled: boolean) => void;
  launchAtStartupError?: string | null;
}

const SPEED_PRESETS = [
  { label: 'Slow', value: 0.5 },
  { label: '33⅓ RPM', value: 1.0 },
  { label: '45 RPM', value: 1.35 },
  { label: 'Fast', value: 1.9 },
];

export function SettingsPanel({
  settings,
  onUpdateSettings,
  onResetSettings,
  storageDescription = 'Preferences save locally in your browser.',
  onChooseCustomCover,
  onRemoveCustomCover,
  onChooseCustomVinyl,
  onRemoveCustomVinyl,
  onChooseCustomBackground,
  onRemoveCustomBackground,
  isNative = false,
  coverBusy = false,
  coverError = null,
  vinylBusy = false,
  vinylError = null,
  backgroundBusy = false,
  backgroundError = null,
  clickThroughAvailable = true,
  launchAtStartup,
  onLaunchAtStartupChange,
  launchAtStartupError = null,
}: SettingsPanelProps) {
  const [confirmingReset, setConfirmingReset] = useState(false);

  const handleBrowserFile = (
    event: React.ChangeEvent<HTMLInputElement>,
    onChoose?: (file?: File) => void,
  ) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) onChoose?.(file);
  };

  return (
    <aside
      aria-label={t(settings.language, 'Widget customization settings')}
      className="rounded-2xl border border-white/[0.08] bg-[#13151B] p-6 space-y-6"
    >
      <div className="flex items-start justify-between gap-4 border-b border-white/[0.06] pb-4">
        <div>
          <h2 className="text-base font-semibold text-[#F3F4F6]">
            {t(settings.language, 'Widget Settings')}
          </h2>
          <p className="text-xs text-[#88909E] mt-1">{t(settings.language, storageDescription)}</p>
        </div>

        <button
          type="button"
          onClick={() => setConfirmingReset(true)}
          aria-expanded={confirmingReset}
          title={t(settings.language, 'Reset all widget settings to defaults')}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#9CA3B0] hover:text-white hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>{t(settings.language, 'Reset')}</span>
        </button>
      </div>

      {confirmingReset && (
        <div
          role="alertdialog"
          aria-labelledby="reset-confirm-title"
          aria-describedby="reset-confirm-text"
          onKeyDown={(event) => { if (event.key === 'Escape') setConfirmingReset(false); }}
          className="space-y-3 rounded-xl border border-[#E5A952]/40 bg-[#E5A952]/[0.07] p-4"
        >
          <div className="space-y-1">
            <p id="reset-confirm-title" className="text-xs font-semibold text-[#F3F4F6]">{t(settings.language, 'Reset all settings?')}</p>
            <p id="reset-confirm-text" className="text-[11px] text-[#9CA3B0]">{t(settings.language, 'Everything returns to defaults, and your cover, vinyl and background images are deleted from the app.')}</p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmingReset(false)}
              className="px-3 py-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] text-xs font-medium text-[#D6DAE2] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]"
            >
              {t(settings.language, 'Cancel')}
            </button>
            <button
              type="button"
              onClick={() => { setConfirmingReset(false); onResetSettings(); }}
              className="px-3 py-2 rounded-lg bg-[#E5A952] hover:bg-[#EDB96C] text-xs font-semibold text-[#111318] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              {t(settings.language, 'Reset')}
            </button>
          </div>
        </div>
      )}

      <div className="space-y-2">
        <label htmlFor="settings-language" className="text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Language')}</label>
        <select id="settings-language" value={settings.language} onChange={(event) => onUpdateSettings({ language: event.target.value as WidgetSettings['language'] })} className="w-full rounded-lg border border-white/[0.08] bg-[#0B0C10] px-3 py-2 text-xs text-[#D6DAE2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]">
          <option value="en">{t(settings.language, 'English')}</option><option value="ru">{t(settings.language, 'Russian')}</option>
        </select>
      </div>

      <div className="space-y-3 pt-2 border-t border-white/[0.06]">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Album Cover')}</span>
          <span className="text-[11px] text-[#7C8391]">
            {t(settings.language, settings.coverMode === 'custom' ? 'Custom Cover' : 'Track Cover')}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#0B0C10] border border-white/[0.06]">
          {(['track', 'custom'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => onUpdateSettings({ coverMode: mode })}
              className={`py-2 px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] ${
                settings.coverMode === mode
                  ? 'bg-[#222631] text-white shadow-sm'
                  : 'text-[#88909E] hover:text-[#D6DAE2]'
              }`}
            >
              {t(settings.language, mode === 'track' ? 'Track Cover' : 'Custom Cover')}
            </button>
          ))}
        </div>
        {settings.coverMode === 'custom' && (
          <div className="space-y-2">
            <div className="flex gap-2">
              <button
                type="button"
                disabled={coverBusy}
                onClick={() => {
                  if (!isNative) {
                    document.getElementById('custom-cover-file-input')?.click();
                  } else {
                    onChooseCustomCover?.();
                  }
                }}
                className="inline-flex flex-1 items-center justify-center gap-2 px-3 py-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] disabled:opacity-50 text-xs font-medium text-[#D6DAE2] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]"
              >
                <ImagePlus className="w-3.5 h-3.5" />
              {t(settings.language, coverBusy ? 'Loading…' : settings.customCoverId ? 'Replace Image' : 'Choose Image')}
              </button>
              {settings.customCoverId && (
                <button
                  type="button"
                  disabled={coverBusy}
                  onClick={onRemoveCustomCover}
                  aria-label={t(settings.language, 'Remove custom cover')}
                  title={t(settings.language, 'Remove custom cover')}
                  className="inline-flex items-center justify-center px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] disabled:opacity-50 text-[#9CA3B0] hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {!isNative && (
              <input
                id="custom-cover-file-input"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif"
                onChange={(event) => handleBrowserFile(event, onChooseCustomCover)}
                className="hidden"
              />
            )}
            <p className="text-[11px] text-[#7C8391]">{t(settings.language, 'PNG, JPG or WebP · up to 100 MB; GIF · up to 20 MB')}</p>
          </div>
        )}
        {coverError && <p role="alert" className="text-[11px] text-red-300">{t(settings.language, coverError)}</p>}
      </div>

      <div className="space-y-3 pt-2 border-t border-white/[0.06]">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Vinyl Texture')}</span>
          <span className="text-[11px] text-[#7C8391]">
            {t(settings.language, settings.vinylTextureMode === 'custom' ? 'Custom Vinyl' : 'Default Vinyl')}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#0B0C10] border border-white/[0.06]">
          {(['default', 'custom'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => onUpdateSettings({ vinylTextureMode: mode })}
              className={`py-2 px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] ${
                settings.vinylTextureMode === mode
                  ? 'bg-[#222631] text-white shadow-sm'
                  : 'text-[#88909E] hover:text-[#D6DAE2]'
              }`}
            >
              {t(settings.language, mode === 'default' ? 'Default Vinyl' : 'Custom Vinyl')}
            </button>
          ))}
        </div>
        {settings.vinylTextureMode === 'custom' && (
          <div className="space-y-2">
            <div className="flex gap-2">
              <button
                type="button"
                disabled={vinylBusy}
                onClick={() => {
                  if (!isNative) {
                    document.getElementById('custom-vinyl-file-input')?.click();
                  } else {
                    onChooseCustomVinyl?.();
                  }
                }}
                className="inline-flex flex-1 items-center justify-center gap-2 px-3 py-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] disabled:opacity-50 text-xs font-medium text-[#D6DAE2] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]"
              >
                <ImagePlus className="w-3.5 h-3.5" />
              {t(settings.language, vinylBusy ? 'Loading…' : settings.customVinylId ? 'Replace Texture' : 'Choose Texture')}
              </button>
              {settings.customVinylId && (
                <button
                  type="button"
                  disabled={vinylBusy}
                  onClick={onRemoveCustomVinyl}
                  aria-label={t(settings.language, 'Remove custom vinyl texture')}
                  title={t(settings.language, 'Remove custom vinyl texture')}
                  className="inline-flex items-center justify-center px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] disabled:opacity-50 text-[#9CA3B0] hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {!isNative && (
              <input
                id="custom-vinyl-file-input"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif"
                onChange={(event) => handleBrowserFile(event, onChooseCustomVinyl)}
                className="hidden"
              />
            )}
            <p className="text-[11px] text-[#7C8391]">{t(settings.language, 'PNG, JPG or WebP · up to 100 MB; GIF · up to 20 MB')}</p>
          </div>
        )}
        {vinylError && <p role="alert" className="text-[11px] text-red-300">{t(settings.language, vinylError)}</p>}
      </div>

      <div className="space-y-3 pt-2 border-t border-white/[0.06]">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Widget Background')}</span>
        </div>
        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#0B0C10] border border-white/[0.06]">
          {(['default', 'solid', 'gradient', 'image'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => onUpdateSettings({ backgroundMode: mode })}
              className={`py-2 px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] ${
                settings.backgroundMode === mode
                  ? 'bg-[#222631] text-white shadow-sm'
                  : 'text-[#88909E] hover:text-[#D6DAE2]'
              }`}
            >
              {t(settings.language, mode === 'default' ? 'Default' : mode === 'solid' ? 'Solid Color' : mode === 'gradient' ? 'Gradient' : 'Custom Image')}
            </button>
          ))}
        </div>

        {settings.backgroundMode === 'solid' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="widget-background-color" className="text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Color')}</label>
              <input
                id="widget-background-color"
                type="color"
                value={settings.backgroundColor}
                onChange={(event) => onUpdateSettings({ backgroundColor: event.target.value.toUpperCase() })}
                className="h-8 w-10 cursor-pointer rounded-md border border-white/[0.12] bg-transparent p-0.5"
              />
            </div>
            <label htmlFor="widget-background-opacity" className="flex items-center justify-between text-xs font-medium text-[#D6DAE2]">
              <span>{t(settings.language, 'Background Opacity')}</span>
              <span className="font-mono tabular-nums text-[#E5A952]">{settings.backgroundOpacity}%</span>
            </label>
            <input
              id="widget-background-opacity"
              type="range"
              min={0}
              max={100}
              step={1}
              value={settings.backgroundOpacity}
              onChange={(event) => onUpdateSettings({ backgroundOpacity: Number(event.target.value) })}
              className="w-full np-slider"
            />
          </div>
        )}

        {settings.backgroundMode === 'gradient' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-xs font-medium text-[#D6DAE2]">
                <span>{t(settings.language, 'Color 1')}</span>
                <input
                  type="color"
                  value={settings.backgroundGradientFrom}
                  onChange={(event) => onUpdateSettings({ backgroundGradientFrom: event.target.value.toUpperCase() })}
                  className="h-8 w-full cursor-pointer rounded-md border border-white/[0.12] bg-transparent p-0.5"
                />
              </label>
              <label className="space-y-1 text-xs font-medium text-[#D6DAE2]">
                <span>{t(settings.language, 'Color 2')}</span>
                <input
                  type="color"
                  value={settings.backgroundGradientTo}
                  onChange={(event) => onUpdateSettings({ backgroundGradientTo: event.target.value.toUpperCase() })}
                  className="h-8 w-full cursor-pointer rounded-md border border-white/[0.12] bg-transparent p-0.5"
                />
              </label>
            </div>
            <label htmlFor="widget-background-direction" className="block text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Direction')}</label>
            <select
              id="widget-background-direction"
              value={settings.backgroundGradientDirection}
              onChange={(event) => onUpdateSettings({ backgroundGradientDirection: event.target.value as WidgetSettings['backgroundGradientDirection'] })}
              className="w-full rounded-lg border border-white/[0.08] bg-[#0B0C10] px-3 py-2 text-xs text-[#D6DAE2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]"
            >
              <option value="left-to-right">{t(settings.language, 'Left to Right')}</option>
              <option value="top-to-bottom">{t(settings.language, 'Top to Bottom')}</option>
              <option value="diagonal">{t(settings.language, 'Diagonal')}</option>
            </select>
            <label htmlFor="widget-gradient-opacity" className="flex items-center justify-between text-xs font-medium text-[#D6DAE2]">
              <span>{t(settings.language, 'Background Opacity')}</span>
              <span className="font-mono tabular-nums text-[#E5A952]">{settings.backgroundOpacity}%</span>
            </label>
            <input
              id="widget-gradient-opacity"
              type="range"
              min={0}
              max={100}
              step={1}
              value={settings.backgroundOpacity}
              onChange={(event) => onUpdateSettings({ backgroundOpacity: Number(event.target.value) })}
              className="w-full np-slider"
            />
          </div>
        )}

        {settings.backgroundMode === 'image' && (
          <div className="space-y-2">
            <div className="flex gap-2">
              <button
                type="button"
                disabled={backgroundBusy}
                onClick={() => {
                  if (!isNative) {
                    document.getElementById('custom-background-file-input')?.click();
                  } else {
                    onChooseCustomBackground?.();
                  }
                }}
                className="inline-flex flex-1 items-center justify-center gap-2 px-3 py-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] disabled:opacity-50 text-xs font-medium text-[#D6DAE2] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                {t(settings.language, backgroundBusy ? 'Loading…' : settings.customBackgroundId ? 'Replace Image' : 'Choose Image')}
              </button>
              {settings.customBackgroundId && (
                <button
                  type="button"
                  disabled={backgroundBusy}
                  onClick={onRemoveCustomBackground}
                  aria-label={t(settings.language, 'Remove custom widget background')}
                  title={t(settings.language, 'Remove custom widget background')}
                  className="inline-flex items-center justify-center px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] disabled:opacity-50 text-[#9CA3B0] hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {!isNative && (
              <input
                id="custom-background-file-input"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif"
                onChange={(event) => handleBrowserFile(event, onChooseCustomBackground)}
                className="hidden"
              />
            )}
            <p className="text-[11px] text-[#7C8391]">{t(settings.language, 'PNG, JPG or WebP · up to 100 MB; GIF · up to 20 MB')}</p>
            <label htmlFor="widget-background-dim" className="flex items-center justify-between text-xs font-medium text-[#D6DAE2]">
              <span>{t(settings.language, 'Image Darkening')}</span>
              <span className="font-mono tabular-nums text-[#E5A952]">{settings.backgroundImageDim}%</span>
            </label>
            <input
              id="widget-background-dim"
              type="range"
              min={0}
              max={100}
              step={1}
              value={settings.backgroundImageDim}
              onChange={(event) => onUpdateSettings({ backgroundImageDim: Number(event.target.value) })}
              className="w-full np-slider"
            />
          </div>
        )}
        {backgroundError && <p role="alert" className="text-[11px] text-red-300">{t(settings.language, backgroundError)}</p>}
      </div>

      {/* Application Mode */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Display Mode')}</span>
          <span className="text-[11px] text-[#7C8391]">
            {t(settings.language, settings.mode === 'persistent' ? 'Always visible' : 'Auto-dismiss')}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#0B0C10] border border-white/[0.06]">
          {(['persistent', 'notification'] as WidgetDisplayMode[]).map((modeOption) => {
            const active = settings.mode === modeOption;
            return (
              <button
                key={modeOption}
                type="button"
                onClick={() => onUpdateSettings({ mode: modeOption })}
                className={`py-2 px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] ${
                  active
                    ? 'bg-[#222631] text-white shadow-sm'
                    : 'text-[#88909E] hover:text-[#D6DAE2]'
                }`}
              >
                {t(settings.language, modeOption === 'persistent' ? 'Persistent' : 'Notification')}
              </button>
            );
          })}
        </div>
      </div>

      {/* Notification Duration */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <label
            htmlFor="notification-duration-slider"
            className="text-xs font-medium text-[#D6DAE2]"
          >
            {t(settings.language, 'Notification Duration')}
          </label>
          <span className="text-xs font-mono tabular-nums text-[#E5A952]">
            {settings.notificationDurationSeconds}s
          </span>
        </div>
        <input
          id="notification-duration-slider"
          type="range"
          min={2}
          max={15}
          step={1}
          value={settings.notificationDurationSeconds}
          onChange={(e) =>
            onUpdateSettings({ notificationDurationSeconds: Number(e.target.value) })
          }
          className="w-full np-slider"
        />
        <div className="flex justify-between text-[11px] font-mono tabular-nums text-[#666D7A]">
          <span>2s</span>
          <span>8s</span>
          <span>15s</span>
        </div>

      </div>

      {/* Vinyl Position */}
      <div className="space-y-2.5 pt-2 border-t border-white/[0.06]">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Vinyl Position')}</span>
          <span className="text-[11px] text-[#7C8391]">{t(settings.language, 'Behind cover')}</span>
        </div>

        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#0B0C10] border border-white/[0.06]">
          {(['left', 'right'] as VinylPosition[]).map((pos) => {
            const active = settings.vinylPosition === pos;
            return (
              <button
                key={pos}
                type="button"
                onClick={() => onUpdateSettings({ vinylPosition: pos })}
                className={`py-2 px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] ${
                  active
                    ? 'bg-[#222631] text-white shadow-sm'
                    : 'text-[#88909E] hover:text-[#D6DAE2]'
                }`}
              >
                {t(settings.language, pos === 'left' ? 'Left of Cover' : 'Right of Cover')}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2 pt-2">
        <div className="flex items-center justify-between">
          <label
            htmlFor="vinyl-protrusion-slider"
            className="text-xs font-medium text-[#D6DAE2]"
          >
            {t(settings.language, 'Vinyl Protrusion')}
          </label>
          <span className="text-xs font-mono tabular-nums text-[#E5A952]">
            {Math.round(settings.vinylProtrusion * 100)}%
          </span>
        </div>
        <input
          id="vinyl-protrusion-slider"
          type="range"
          min={25}
          max={80}
          step={5}
          value={Math.round(settings.vinylProtrusion * 100)}
          onChange={(e) =>
            onUpdateSettings({ vinylProtrusion: Number(e.target.value) / 100 })
          }
          className="w-full np-slider"
        />
        <div className="flex justify-between text-[11px] font-mono tabular-nums text-[#666D7A]">
          <span>25%</span>
          <span>80%</span>
        </div>
      </div>

      {/* Vinyl Color Swatches */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Vinyl Color')}</span>
          <span className="text-[11px] text-[#88909E]">
            {VINYL_COLOR_OPTIONS.find((c) => c.id === settings.vinylColor)?.label}
          </span>
        </div>
        <p className={`text-[11px] ${settings.vinylTextureMode === 'custom' ? 'text-[#D4A45B]' : 'text-[#7C8391]'}`}>
          {t(settings.language, 'Works only when Vinyl Texture is set to Default Vinyl.')}
        </p>

        <div className="grid grid-cols-3 gap-2">
          {VINYL_COLOR_OPTIONS.map((option) => {
            const active = settings.vinylColor === option.id;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() =>
                  onUpdateSettings({ vinylColor: option.id as VinylColorPresetId })
                }
                className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] ${
                  active
                    ? 'border-[#E5A952]/70 bg-white/[0.06] text-white'
                    : 'border-white/[0.06] bg-white/[0.02] hover:bg-white/[0.05] text-[#9CA3B0]'
                }`}
              >
                <span
                  className="w-3.5 h-3.5 rounded-full shrink-0 ring-1 ring-white/20"
                  style={{ backgroundColor: option.baseHex }}
                  aria-hidden="true"
                />
                <span className="text-[11px] font-medium truncate">
                  {t(settings.language, option.label.split(' ')[0])}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Rotation Speed */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <label
            htmlFor="rotation-speed-slider"
            className="text-xs font-medium text-[#D6DAE2]"
          >
            {t(settings.language, 'Rotation Speed')}
          </label>
          <span className="text-xs font-mono tabular-nums text-[#E5A952]">
            {settings.rotationSpeed.toFixed(2)}x
          </span>
        </div>
        <input
          id="rotation-speed-slider"
          type="range"
          min={0.3}
          max={2.4}
          step={0.05}
          value={settings.rotationSpeed}
          onChange={(e) =>
            onUpdateSettings({ rotationSpeed: Number(e.target.value) })
          }
          className="w-full np-slider"
        />
        <div className="grid grid-cols-4 gap-1.5 pt-0.5">
          {SPEED_PRESETS.map((preset) => {
            const isClose = Math.abs(settings.rotationSpeed - preset.value) < 0.06;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => onUpdateSettings({ rotationSpeed: preset.value })}
                className={`py-1.5 px-2 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] ${
                  isClose
                    ? 'bg-[#222631] text-white'
                    : 'bg-white/[0.03] text-[#88909E] hover:text-[#D6DAE2]'
                }`}
              >
                {t(settings.language, preset.label)}
              </button>
            );
          })}
        </div>
      </div>

      {/* Widget Scale & Inline Controls */}
      <div className="space-y-4 pt-2 border-t border-white/[0.06]">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="widget-scale-slider" className="text-xs font-medium text-[#D6DAE2]">
              {t(settings.language, 'Widget Scale')}
            </label>
            <span className="text-xs font-mono tabular-nums text-[#E5A952]">
              {settings.widgetScale.toFixed(2)}×
            </span>
          </div>
          <input
            id="widget-scale-slider"
            type="range"
            min={0.75}
            max={1.25}
            step={0.05}
            value={settings.widgetScale}
            onChange={(e) => onUpdateSettings({ widgetScale: Number(e.target.value) })}
            className="w-full np-slider"
          />
          <div className="flex justify-between text-[11px] font-mono tabular-nums text-[#666D7A]">
            <span>0.75×</span>
            <span>1.25×</span>
          </div>
        </div>

        <div className="space-y-2">
          <span className="text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Widget Size')}</span>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#0B0C10] border border-white/[0.06]">
            {(['compact', 'standard', 'large'] as WidgetSizePreset[]).map((size) => {
              const active = settings.widgetSize === size;
              return (
                <button
                  key={size}
                  type="button"
                  onClick={() => onUpdateSettings({ widgetSize: size })}
                  className={`py-1.5 px-2 rounded-lg text-xs font-medium capitalize transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] ${
                    active
                      ? 'bg-[#222631] text-white shadow-sm'
                      : 'text-[#88909E] hover:text-[#D6DAE2]'
                  }`}
                >
                {t(settings.language, size[0].toUpperCase() + size.slice(1))}
                </button>
              );
            })}
          </div>
        </div>

        <label className="flex items-center justify-between gap-3 cursor-pointer py-1">
          <div>
            <span className="block text-xs font-medium text-[#D6DAE2]">
              {t(settings.language, 'Inline Transport Controls')}
            </span>
            <span className="block text-[11px] text-[#7C8391]">
              {t(settings.language, 'Show play, pause, and skip inside the widget')}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.showInlineControls}
            onClick={() =>
              onUpdateSettings({ showInlineControls: !settings.showInlineControls })
            }
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] ${
              settings.showInlineControls ? 'bg-[#E5A952]' : 'bg-white/[0.14]'
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 rounded-full bg-[#111318] transition-transform ${
                settings.showInlineControls ? 'translate-x-4.5' : 'translate-x-1'
              }`}
            />
          </button>
        </label>

        <label className="flex items-center justify-between gap-3 cursor-pointer py-1">
          <div>
            <span className="block text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Always on Top')}</span>
            <span className="block text-[11px] text-[#7C8391]">{t(settings.language, 'Keep the widget above other windows')}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.alwaysOnTop}
            onClick={() => onUpdateSettings({ alwaysOnTop: !settings.alwaysOnTop })}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] ${settings.alwaysOnTop ? 'bg-[#E5A952]' : 'bg-white/[0.14]'}`}
          >
            <span className={`inline-block h-3.5 w-3.5 rounded-full bg-[#111318] transition-transform ${settings.alwaysOnTop ? 'translate-x-4.5' : 'translate-x-1'}`} />
          </button>
        </label>

        <label className={`flex items-center justify-between gap-3 py-1 ${clickThroughAvailable ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}>
          <div>
            <span className="block text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Click-through')}</span>
            <span className="block text-[11px] text-[#7C8391]">{t(settings.language, 'Let mouse clicks pass through the widget')}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.clickThrough}
            disabled={!clickThroughAvailable}
            onClick={() => onUpdateSettings({ clickThrough: !settings.clickThrough })}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] disabled:cursor-not-allowed ${settings.clickThrough ? 'bg-[#E5A952]' : 'bg-white/[0.14]'}`}
          >
            <span className={`inline-block h-3.5 w-3.5 rounded-full bg-[#111318] transition-transform ${settings.clickThrough ? 'translate-x-4.5' : 'translate-x-1'}`} />
          </button>
        </label>
        {settings.clickThrough && clickThroughAvailable && (
          <p role="status" className="text-[11px] text-[#D4A45B]">
            {t(settings.language, 'Click-through is active. Press Ctrl+Alt+Shift+I to restore mouse interaction.')}
          </p>
        )}
        {!clickThroughAvailable && (
          <p role="alert" className="text-[11px] text-amber-200">
            {t(settings.language, 'Emergency shortcut Ctrl+Alt+Shift+I could not be registered. Click-through is unavailable.')}
          </p>
        )}

        {launchAtStartup !== undefined && (
          <label className="flex items-center justify-between gap-3 cursor-pointer py-1">
            <div>
              <span className="block text-xs font-medium text-[#D6DAE2]">{t(settings.language, 'Launch at Startup')}</span>
              <span className="block text-[11px] text-[#7C8391]">{t(settings.language, 'Start the widget when you sign in to Windows')}</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={launchAtStartup}
              onClick={() => onLaunchAtStartupChange?.(!launchAtStartup)}
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] ${launchAtStartup ? 'bg-[#E5A952]' : 'bg-white/[0.14]'}`}
            >
              <span className={`inline-block h-3.5 w-3.5 rounded-full bg-[#111318] transition-transform ${launchAtStartup ? 'translate-x-4.5' : 'translate-x-1'}`} />
            </button>
          </label>
        )}
        {launchAtStartupError && <p role="alert" className="text-[11px] text-red-300">{t(settings.language, launchAtStartupError)}</p>}
      </div>
    </aside>
  );
}
