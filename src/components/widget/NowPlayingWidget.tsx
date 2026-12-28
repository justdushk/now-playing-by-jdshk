import { useEffect, useState, type MouseEvent } from 'react';
import { Disc3, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import {
  SOURCE_LABELS,
  type MusicCommandCapabilities,
  type Track,
  type WidgetSettings,
} from '../../types/music';
import { formatDuration } from '../../services/musicSourceManager';
import { getWidgetLayout } from '../../utils/widgetLayout';
import { VinylDisc } from './VinylDisc';
import { t } from '../../i18n';

interface NowPlayingWidgetProps {
  track: Track;
  settings: WidgetSettings;
  isVisible: boolean;
  onTogglePlayPause: () => void;
  onNextTrack: () => void;
  onPrevTrack: () => void;
  onSeek: (positionSeconds: number) => void;
  artworkUrl?: string;
  onCustomArtworkError?: () => void;
  vinylTextureUrl?: string;
  onCustomVinylTextureError?: () => void;
  backgroundImageUrl?: string;
  onCustomBackgroundError?: () => void;
  capabilities?: MusicCommandCapabilities;
  hasMedia?: boolean;
  clickThroughActive?: boolean;
}

export function NowPlayingWidget({
  track,
  settings,
  isVisible,
  onTogglePlayPause,
  onNextTrack,
  onPrevTrack,
  onSeek,
  artworkUrl,
  onCustomArtworkError,
  vinylTextureUrl,
  onCustomVinylTextureError,
  backgroundImageUrl,
  onCustomBackgroundError,
  capabilities,
  hasMedia = true,
  clickThroughActive = false,
}: NowPlayingWidgetProps) {
  const [artworkFailed, setArtworkFailed] = useState(false);
  const displayArtworkUrl = settings.coverMode === 'custom' && artworkUrl
    ? artworkUrl
    : track.artworkUrl;

  useEffect(() => {
    setArtworkFailed(false);
  }, [displayArtworkUrl]);

  const { dims, protrusionPx, stageWidthPx, cardWidthPx } = getWidgetLayout(
    settings.widgetSize,
    settings.vinylProtrusion,
  );
  const isPlaying = track.playbackState === 'playing';
  const durationSeconds = track.durationSeconds ?? 0;
  const canSeek = capabilities?.seek ?? true;
  const canPlayPause = isPlaying ? (capabilities?.pause ?? true) : (capabilities?.play ?? true);
  const isVinylLeft = settings.vinylPosition === 'left';
  const dragRegionAttribute = clickThroughActive ? undefined : '';
  const backgroundDirections = {
    'left-to-right': '90deg',
    'top-to-bottom': '180deg',
    diagonal: '135deg',
  } as const;

  const progressPct =
    durationSeconds > 0
      ? Math.min(100, Math.max(0, (track.positionSeconds / durationSeconds) * 100))
      : 0;

  const handleProgressClick = (event: MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!canSeek || durationSeconds <= 0 || rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    onSeek(Math.round(ratio * durationSeconds));
  };

  const coverTranslateX = isVinylLeft ? protrusionPx : 0;
  const vinylTranslateX = isVinylLeft ? 0 : stageWidthPx - dims.vinylPx;

  return (
    <aside
      aria-label={t(settings.language, 'Now Playing desktop widget')}
      aria-hidden={!isVisible}
      data-tauri-drag-region={dragRegionAttribute}
      style={{ zoom: settings.widgetScale }}
      // Appears at once and fades out; `invisible` applies only when the fade has finished.
      // A plain opacity fade has no movement, so it also runs with reduced motion.
      className={`max-w-full ${
        isVisible
          ? 'opacity-100'
          : 'invisible opacity-0 pointer-events-none transition-[opacity,visibility] duration-1000 ease-linear'
      }`}
    >
      {/* Horizontal dark desktop widget surface */}
      <div
        className={`relative ${settings.backgroundMode === 'default' ? '' : 'isolate'} rounded-2xl bg-[#14161B]/92 backdrop-blur-xl border border-white/[0.08] select-none flex items-center max-w-full`}
        data-tauri-drag-region={dragRegionAttribute}
        style={{
          width: `${cardWidthPx}px`,
          padding: `${dims.cardPaddingPx}px`,
          gap: `${dims.columnGapPx}px`,
        }}
      >
        {settings.backgroundMode !== 'default' && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute z-0 overflow-hidden"
            style={{ inset: '1px', borderRadius: '15px' }}
          >
            {settings.backgroundMode === 'solid' && (
              <div
                className="absolute inset-0"
                style={{ backgroundColor: withOpacity(settings.backgroundColor, settings.backgroundOpacity) }}
              />
            )}
            {settings.backgroundMode === 'gradient' && (
              <div
                className="absolute inset-0"
                style={{
                  backgroundImage: `linear-gradient(${backgroundDirections[settings.backgroundGradientDirection]}, ${withOpacity(settings.backgroundGradientFrom, settings.backgroundOpacity)}, ${withOpacity(settings.backgroundGradientTo, settings.backgroundOpacity)})`,
                }}
              />
            )}
            {settings.backgroundMode === 'image' && backgroundImageUrl && (
              <>
                <img
                  src={backgroundImageUrl}
                  alt=""
                  onError={onCustomBackgroundError}
                  className="absolute inset-0 h-full w-full object-cover"
                  draggable={false}
                />
                <div
                  className="absolute inset-0 bg-black"
                  style={{ opacity: settings.backgroundImageDim / 100 }}
                />
              </>
            )}
          </div>
        )}

        {/* LEFT SECTION: Square Album Cover + Protruding Spinning Vinyl Behind It */}
        <div
          className={`relative shrink-0 ${settings.backgroundMode === 'default' ? '' : 'z-10'}`}
          data-tauri-drag-region={dragRegionAttribute}
          style={{
            width: `${stageWidthPx}px`,
            height: `${dims.coverPx}px`,
          }}
        >
          {/* Partially visible spinning vinyl record positioned behind album cover */}
          <div
            className="absolute left-0 top-1/2 z-0 pointer-events-none motion-safe-only transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
            data-tauri-drag-region={dragRegionAttribute}
            style={{
              transform: `translate3d(${vinylTranslateX}px, -50%, 0)`,
            }}
          >
            <VinylDisc
              sizePx={dims.vinylPx}
              isPlaying={isPlaying}
              rotationSpeed={settings.rotationSpeed}
              vinylColor={settings.vinylColor}
              labelAccentHex={track.labelAccentHex}
              artworkUrl={displayArtworkUrl}
              albumTitle={track.album}
              textureMode={settings.vinylTextureMode}
              customTextureUrl={vinylTextureUrl}
              onCustomTextureError={onCustomVinylTextureError}
            />
          </div>

          {/* Foreground square album cover casting a directional shadow onto the vinyl */}
          <div
            className="absolute left-0 top-0 z-10 rounded-xl overflow-hidden bg-[#1D2027] ring-1 ring-white/10 motion-safe-only transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
            data-tauri-drag-region={dragRegionAttribute}
            style={{
              width: `${dims.coverPx}px`,
              height: `${dims.coverPx}px`,
              transform: `translate3d(${coverTranslateX}px, 0, 0)`,
              boxShadow: isVinylLeft
                ? '-14px 12px 28px rgba(0, 0, 0, 0.72), 0 8px 20px rgba(0, 0, 0, 0.45)'
                : '14px 12px 28px rgba(0, 0, 0, 0.72), 0 8px 20px rgba(0, 0, 0, 0.45)',
            }}
          >
            {!artworkFailed ? (
              <img
                src={displayArtworkUrl}
                alt={`${track.album} album artwork`}
                referrerPolicy="no-referrer"
                onError={() => {
                  setArtworkFailed(true);
                  if (settings.coverMode === 'custom') onCustomArtworkError?.();
                }}
                className="w-full h-full object-cover scale-[1.06]"
                draggable={false}
                data-tauri-drag-region={dragRegionAttribute}
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#232630] to-[#15171D] p-3 text-center">
                <Disc3 className="w-8 h-8 text-white/40" />
                <span className="text-[11px] text-white/60 font-medium line-clamp-2">
                  {track.album}
                </span>
              </div>
            )}

            {/* Subtle top glass edge highlight */}
            <div className="absolute inset-0 rounded-xl ring-1 ring-inset ring-white/10 pointer-events-none" />
          </div>
        </div>

        {/* RIGHT SECTION: Track Metadata, Progress & Playback Controls */}
        <div
          className={`flex-1 min-w-0 flex flex-col ${settings.backgroundMode === 'default' ? '' : 'relative z-10'} ${
            settings.showInlineControls ? 'justify-between' : 'justify-center gap-3.5'
          }`}
          data-tauri-drag-region={dragRegionAttribute}
          style={{
            minHeight: `${dims.coverPx}px`,
          }}
        >
          {/* Track Title + Artist & Source */}
          <div className="space-y-1 min-w-0" data-tauri-drag-region={dragRegionAttribute}>
            <h2
              className={`np-readable-text font-semibold tracking-[-0.01em] text-[#F3F4F6] truncate ${dims.titleClass}`}
              title={track.title}
              data-tauri-drag-region={dragRegionAttribute}
            >
              {track.title}
            </h2>

            <div
              className={`flex items-center gap-1.5 text-[#9CA3B0] min-w-0 ${dims.subtitleClass}`}
              data-tauri-drag-region={dragRegionAttribute}
            >
              {hasMedia && <>
                <span className="np-readable-text truncate" data-tauri-drag-region={dragRegionAttribute}>{track.artist}</span>
                <span aria-hidden="true" className="text-[#565C68] shrink-0" data-tauri-drag-region={dragRegionAttribute}>·</span>
                <span className="np-readable-text text-[#78808E] whitespace-nowrap shrink-0" data-tauri-drag-region={dragRegionAttribute}>
                  {t(settings.language, track.sourceName || SOURCE_LABELS[track.source])}
                </span>
              </>}
            </div>
          </div>

          {/* Interactive Progress Bar + Tabular Timestamps */}
          <div className="space-y-1" data-tauri-drag-region={dragRegionAttribute}>
            <div
              role="slider"
              aria-label={t(settings.language, 'Track playback position')}
              aria-valuemin={0}
              aria-valuemax={durationSeconds}
              aria-valuenow={Math.round(track.positionSeconds)}
              aria-disabled={!canSeek || durationSeconds <= 0}
              tabIndex={canSeek && durationSeconds > 0 ? 0 : -1}
              onClick={handleProgressClick}
              onKeyDown={(e) => {
                if (!canSeek || durationSeconds <= 0) return;
                if (e.key === 'ArrowRight') {
                  onSeek(Math.min(durationSeconds, track.positionSeconds + 5));
                } else if (e.key === 'ArrowLeft') {
                  onSeek(Math.max(0, track.positionSeconds - 5));
                }
              }}
              className={`group relative h-3 flex items-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]/70 ${canSeek && durationSeconds > 0 ? 'cursor-pointer' : 'cursor-default opacity-70'}`}
            >
              <div className="w-full h-[3px] rounded-full bg-white/[0.10] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#ECEEF2] transition-[width] duration-200 ease-linear"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <div
                className="absolute w-2.5 h-2.5 rounded-full bg-white shadow-sm opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-150 -translate-x-1/2 pointer-events-none"
                style={{ left: `${progressPct}%` }}
              />
            </div>

            <div
              className={`np-readable-text flex items-center justify-between font-mono tabular-nums text-[#7C8391] ${dims.timeClass}`}
              data-tauri-drag-region={dragRegionAttribute}
            >
              <span data-tauri-drag-region={dragRegionAttribute}>{formatDuration(track.positionSeconds)}</span>
              <span data-tauri-drag-region={dragRegionAttribute}>{formatDuration(track.durationSeconds)}</span>
            </div>
          </div>

          {/* Optional Clean Inline Transport Controls */}
          {settings.showInlineControls && (
            <div className="pt-1 border-t border-white/[0.06] flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={onPrevTrack}
                disabled={!hasMedia || !(capabilities?.previous ?? true)}
                aria-label={t(settings.language, 'Previous track')}
                className={`inline-flex items-center justify-center rounded-full bg-white/[0.08] text-[#C7CBD4] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)] hover:bg-white/[0.16] hover:text-white active:scale-95 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]/70 disabled:opacity-35 disabled:pointer-events-none ${dims.skipButtonClass}`}
              >
                <SkipBack className={dims.skipIconClass} />
              </button>

              <button
                type="button"
                onClick={onTogglePlayPause}
                disabled={!hasMedia || !canPlayPause}
                aria-label={t(settings.language, isPlaying ? 'Pause playback' : 'Play playback')}
                className={`rounded-full bg-[#ECEEF2] text-[#111318] hover:bg-white flex items-center justify-center transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] disabled:opacity-35 disabled:pointer-events-none ${dims.playButtonClass}`}
              >
                {isPlaying ? (
                  <Pause className={`${dims.playIconClass} fill-current`} />
                ) : (
                  <Play className={`${dims.playIconClass} fill-current translate-x-[0.5px]`} />
                )}
              </button>

              <button
                type="button"
                onClick={onNextTrack}
                disabled={!hasMedia || !(capabilities?.next ?? true)}
                aria-label={t(settings.language, 'Next track')}
                className={`inline-flex items-center justify-center rounded-full bg-white/[0.08] text-[#C7CBD4] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)] hover:bg-white/[0.16] hover:text-white active:scale-95 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]/70 disabled:opacity-35 disabled:pointer-events-none ${dims.skipButtonClass}`}
              >
                <SkipForward className={dims.skipIconClass} />
              </button>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

function withOpacity(hexColor: string, opacity: number): string {
  const color = Number.parseInt(hexColor.slice(1), 16);
  const red = (color >> 16) & 255;
  const green = (color >> 8) & 255;
  const blue = color & 255;
  return `rgba(${red}, ${green}, ${blue}, ${opacity / 100})`;
}
