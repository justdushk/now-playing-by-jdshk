import { useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Disc3 } from 'lucide-react';
import { ArchitectureView } from './components/prototype/ArchitectureView';
import { DesktopStage } from './components/prototype/DesktopStage';
import { SettingsPanel } from './components/prototype/SettingsPanel';
import { NowPlayingWidget } from './components/widget/NowPlayingWidget';
import { useNowPlayingPrototype } from './hooks/useNowPlayingPrototype';
import { useWidgetSettings } from './hooks/useWidgetSettings';
import { useNativeMusicSource } from './hooks/useNativeMusicSource';
import { useWidgetSettingsSync } from './hooks/useWidgetSettingsSync';
import { useNativeTray } from './hooks/useNativeTray';
import { useNativeWindowOptions } from './hooks/useNativeWindowOptions';
import { useCustomImageUrl } from './hooks/useCustomImageUrl';
import {
  deleteCustomCover,
  deleteCustomImage,
  storeBrowserCover,
  storeBrowserImage,
} from './services/customCoverStorage';
import { WidgetWindowShell } from './components/desktop/WidgetWindowShell';
import { SettingsWindow } from './components/desktop/SettingsWindow';
import { t } from './i18n';

type WorkspaceTab = 'stage' | 'architecture';

export default function App() {
  if (isTauri()) {
    const isSettingsRoute = new URLSearchParams(window.location.search).get('window') === 'settings';
    if (isSettingsRoute) return <SettingsWindow />;

    try {
      if (getCurrentWindow().label === 'settings') return <SettingsWindow />;
    } catch (error) {
      console.error('Failed to identify the current Tauri window:', error);
    }

    return <WidgetWindowApp />;
  }

  return <BrowserPreviewApp />;
}

function WidgetWindowApp() {
  const {
    settings,
    updateSettings,
    getSettings,
  } = useWidgetSettings();
  const {
    currentTrack,
    hasMedia,
    capabilities,
    isWidgetVisible,
    handleTogglePlayPause,
    handleNextTrack,
    handlePrevTrack,
    handleSeek,
  } = useNativeMusicSource(settings);

  const publishCurrentSettings = useWidgetSettingsSync({ updateSettings, getSettings });
  const { clickThroughNotice, clickThroughActive } = useNativeWindowOptions({ settings, isWidgetVisible, updateSettings, publishCurrentSettings });
  useNativeTray({ settings, updateSettings, publishCurrentSettings });
  const customCoverUrl = useCustomImageUrl(settings, 'cover', updateSettings);
  const customVinylUrl = useCustomImageUrl(settings, 'vinyl', updateSettings);
  const customBackgroundUrl = useCustomImageUrl(settings, 'background', updateSettings);
  const handleInvalidWidgetCover = () => {
    const invalidId = settings.customCoverId;
    updateSettings({ coverMode: 'track', customCoverId: null, customCoverMimeType: null });
    if (invalidId) void deleteCustomCover(invalidId).catch((error: unknown) => {
      console.error('Could not remove the invalid custom cover:', error);
    });
  };
  const handleInvalidWidgetVinyl = () => {
    const invalidId = settings.customVinylId;
    updateSettings({ vinylTextureMode: 'default', customVinylId: null, customVinylMimeType: null });
    if (invalidId) void deleteCustomImage(invalidId).catch((error: unknown) => {
      console.error('Could not remove the invalid custom vinyl texture:', error);
    });
  };
  const handleInvalidWidgetBackground = () => {
    const invalidId = settings.customBackgroundId;
    updateSettings({ backgroundMode: 'default', customBackgroundId: null, customBackgroundMimeType: null });
    if (invalidId) void deleteCustomImage(invalidId).catch((error: unknown) => {
      console.error('Could not remove the invalid widget background:', error);
    });
  };

  return (
    <WidgetWindowShell
      clickThroughNotice={clickThroughNotice === 'enabled'
        ? t(settings.language, 'Click-through enabled. Press Ctrl+Alt+Shift+I or use the tray menu to interact again.')
        : clickThroughNotice === 'unavailable'
          ? t(settings.language, 'Emergency shortcut Ctrl+Alt+Shift+I could not be registered. Click-through is unavailable.')
          : null}
      clickThroughActive={clickThroughActive}
    >
      <NowPlayingWidget
        track={currentTrack}
        settings={settings}
        isVisible={isWidgetVisible}
        clickThroughActive={clickThroughActive}
        hasMedia={hasMedia}
        capabilities={capabilities}
        onTogglePlayPause={handleTogglePlayPause}
        onNextTrack={handleNextTrack}
        onPrevTrack={handlePrevTrack}
        onSeek={handleSeek}
        artworkUrl={customCoverUrl ?? undefined}
        onCustomArtworkError={handleInvalidWidgetCover}
        vinylTextureUrl={customVinylUrl ?? undefined}
        onCustomVinylTextureError={handleInvalidWidgetVinyl}
        backgroundImageUrl={customBackgroundUrl ?? undefined}
        onCustomBackgroundError={handleInvalidWidgetBackground}
      />
    </WidgetWindowShell>
  );
}

function BrowserPreviewApp() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('stage');
  const {
    tracks,
    currentTrack,
    settings,
    isWidgetVisible,
    notificationSecondsLeft,
    updateSettings,
    resetSettings,
    handleSelectTrack,
    handleTogglePlayPause,
    handleNextTrack,
    handlePrevTrack,
    handleSeek,
    triggerNotification,
  } = useNowPlayingPrototype();
  const customCoverUrl = useCustomImageUrl(settings, 'cover', updateSettings);
  const customVinylUrl = useCustomImageUrl(settings, 'vinyl', updateSettings);
  const customBackgroundUrl = useCustomImageUrl(settings, 'background', updateSettings);
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverError, setCoverError] = useState<string | null>(null);
  const [vinylBusy, setVinylBusy] = useState(false);
  const [vinylError, setVinylError] = useState<string | null>(null);
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const [backgroundError, setBackgroundError] = useState<string | null>(null);
  const handleInvalidPreviewCover = () => {
    const invalidId = settings.customCoverId;
    updateSettings({ coverMode: 'track', customCoverId: null, customCoverMimeType: null });
    if (invalidId) void deleteCustomCover(invalidId).catch((error: unknown) => {
      console.error('Could not remove the invalid custom cover:', error);
    });
  };
  const handleInvalidPreviewBackground = () => {
    const invalidId = settings.customBackgroundId;
    updateSettings({ backgroundMode: 'default', customBackgroundId: null, customBackgroundMimeType: null });
    if (invalidId) void deleteCustomImage(invalidId).catch((error: unknown) => {
      console.error('Could not remove the invalid widget background:', error);
    });
  };

  const handleChooseBrowserCover = async (file?: File) => {
    if (!file) return;
    setCoverBusy(true);
    setCoverError(null);
    try {
      const cover = await storeBrowserCover(file);
      const previousId = settings.customCoverId;
      updateSettings({ coverMode: 'custom', customCoverId: cover.id, customCoverMimeType: cover.mimeType });
      if (previousId && previousId !== cover.id) {
        await deleteCustomCover(previousId).catch((error: unknown) => {
          setCoverError(error instanceof Error ? error.message : 'Could not remove the previous image.');
        });
      }
    } catch (error) {
      setCoverError(error instanceof Error ? error.message : 'Could not save the selected image.');
    } finally {
      setCoverBusy(false);
    }
  };

  const handleChooseBrowserVinyl = async (file?: File) => {
    if (!file) return;
    setVinylBusy(true);
    setVinylError(null);
    try {
      const texture = await storeBrowserImage(file, 'vinyl');
      const previousId = settings.customVinylId;
      updateSettings({
        vinylTextureMode: 'custom',
        customVinylId: texture.id,
        customVinylMimeType: texture.mimeType,
      });
      if (previousId && previousId !== texture.id) {
        await deleteCustomImage(previousId).catch((error: unknown) => {
          setVinylError(error instanceof Error ? error.message : 'Could not remove the previous texture.');
        });
      }
    } catch (error) {
      setVinylError(error instanceof Error ? error.message : 'Could not save the selected texture.');
    } finally {
      setVinylBusy(false);
    }
  };

  const handleChooseBrowserBackground = async (file?: File) => {
    if (!file) return;
    setBackgroundBusy(true);
    setBackgroundError(null);
    try {
      const background = await storeBrowserImage(file, 'background');
      const previousId = settings.customBackgroundId;
      updateSettings({
        backgroundMode: 'image',
        customBackgroundId: background.id,
        customBackgroundMimeType: background.mimeType,
      });
      if (previousId && previousId !== background.id) {
        await deleteCustomImage(previousId).catch((error: unknown) => {
          setBackgroundError(error instanceof Error ? error.message : 'Could not remove the previous background.');
        });
      }
    } catch (error) {
      setBackgroundError(error instanceof Error ? error.message : 'Could not save the background image.');
    } finally {
      setBackgroundBusy(false);
    }
  };

  const handleRemoveBrowserBackground = async () => {
    const previousId = settings.customBackgroundId;
    updateSettings({ backgroundMode: 'default', customBackgroundId: null, customBackgroundMimeType: null });
    if (previousId) {
      try {
        await deleteCustomImage(previousId);
      } catch (error) {
        setBackgroundError(error instanceof Error ? error.message : 'Could not remove the background image.');
      }
    }
  };

  const handleRemoveBrowserVinyl = async () => {
    const previousId = settings.customVinylId;
    updateSettings({ vinylTextureMode: 'default', customVinylId: null, customVinylMimeType: null });
    if (previousId) {
      try {
        await deleteCustomImage(previousId);
      } catch (error) {
        setVinylError(error instanceof Error ? error.message : 'Could not remove the saved texture.');
      }
    }
  };

  const handleRemoveBrowserCover = async () => {
    const previousId = settings.customCoverId;
    updateSettings({ coverMode: 'track', customCoverId: null, customCoverMimeType: null });
    if (previousId) {
      try {
        await deleteCustomCover(previousId);
      } catch (error) {
        setCoverError(error instanceof Error ? error.message : 'Could not remove the saved image.');
      }
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0C10] text-[#ECEEF2] flex flex-col">
      {/* Clean 3-Zone Top Bar */}
      <header className="border-b border-white/[0.07] bg-[#0B0C10]/90 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-[1240px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-element wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('stage');
            }}
            className="text-base font-semibold tracking-tight text-[#F3F4F6] whitespace-nowrap shrink-0"
          >
            Now Playing
          </a>

          {/* Zone 2: Concise single-line navigation tabs */}
          <nav
            aria-label={t(settings.language, 'Workspace sections')}
            className="flex items-center gap-6 text-sm font-medium"
          >
            <button
              type="button"
              onClick={() => setActiveTab('stage')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] rounded-xs ${
                activeTab === 'stage'
                  ? 'text-white border-[#E5A952]'
                  : 'text-[#88909E] border-transparent hover:text-[#D6DAE2]'
              }`}
            >
              {t(settings.language, 'Widget Preview')}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('architecture')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952] rounded-xs ${
                activeTab === 'architecture'
                  ? 'text-white border-[#E5A952]'
                  : 'text-[#88909E] border-transparent hover:text-[#D6DAE2]'
              }`}
            >
              {t(settings.language, 'Native Architecture')}
            </button>
          </nav>

          {/* Zone 3: Primary action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => {
                setActiveTab('stage');
                handleNextTrack();
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#ECEEF2] hover:bg-white text-[#111318] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A952]"
            >
              <Disc3 className="w-3.5 h-3.5" />
              <span>{t(settings.language, 'Simulate Track Change')}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Workspace Container */}
      <main className="flex-1 w-full max-w-[1240px] mx-auto px-6 py-8">
        {activeTab === 'stage' ? (
          <div className="space-y-6">
            {/* Concise Prototype Intro */}
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="space-y-1">
                <h1 className="text-2xl font-semibold tracking-tight text-[#F3F4F6] text-balance">
                  {t(settings.language, 'Windows 11 Desktop Widget Prototype')}
                </h1>
                <p className="text-sm text-[#88909E] max-w-2xl">
                  {t(settings.language, 'Interactive preview of the layered album sleeve and spinning vinyl widget using simulated playback data.')}
                </p>
              </div>
              <div className="text-xs text-[#7C8391] whitespace-nowrap shrink-0">
                {t(settings.language, 'Mock Playback · Local Settings Persistence')}
              </div>
            </div>

            {/* 2-Column Workspace: Preview Stage + Live Settings */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-8">
                <DesktopStage
                  tracks={tracks}
                  currentTrack={currentTrack}
                  settings={settings}
                  isWidgetVisible={isWidgetVisible}
                  notificationSecondsLeft={notificationSecondsLeft}
                  onSelectTrack={handleSelectTrack}
                  onTogglePlayPause={handleTogglePlayPause}
                  onNextTrack={handleNextTrack}
                  onPrevTrack={handlePrevTrack}
                  onSeek={handleSeek}
                  onTriggerNotification={() => triggerNotification()}
                  artworkUrl={customCoverUrl ?? undefined}
                  onCustomArtworkError={handleInvalidPreviewCover}
                  vinylTextureUrl={customVinylUrl ?? undefined}
                  onCustomVinylTextureError={() => {
                    const invalidId = settings.customVinylId;
                    updateSettings({ vinylTextureMode: 'default', customVinylId: null, customVinylMimeType: null });
                    if (invalidId) void deleteCustomImage(invalidId).catch((error: unknown) => {
                      console.error('Could not remove the invalid custom vinyl texture:', error);
                    });
                  }}
                  backgroundImageUrl={customBackgroundUrl ?? undefined}
                  onCustomBackgroundError={handleInvalidPreviewBackground}
                />
              </div>

              <div className="lg:col-span-4">
                <SettingsPanel
                  settings={settings}
                  onUpdateSettings={updateSettings}
                  onResetSettings={() => {
                    const previousId = settings.customCoverId;
                    const previousVinylId = settings.customVinylId;
                    const previousBackgroundId = settings.customBackgroundId;
                    resetSettings();
                    if (previousId) void deleteCustomCover(previousId).catch((error: unknown) => {
                      setCoverError(error instanceof Error ? error.message : 'Could not remove the saved image.');
                    });
                    if (previousVinylId) void deleteCustomImage(previousVinylId).catch((error: unknown) => {
                      setVinylError(error instanceof Error ? error.message : 'Could not remove the saved texture.');
                    });
                    if (previousBackgroundId) void deleteCustomImage(previousBackgroundId).catch((error: unknown) => {
                      setBackgroundError(error instanceof Error ? error.message : 'Could not remove the background image.');
                    });
                  }}
                  onChooseCustomCover={handleChooseBrowserCover}
                  onRemoveCustomCover={handleRemoveBrowserCover}
                  onChooseCustomVinyl={handleChooseBrowserVinyl}
                  onRemoveCustomVinyl={handleRemoveBrowserVinyl}
                  onChooseCustomBackground={handleChooseBrowserBackground}
                  onRemoveCustomBackground={handleRemoveBrowserBackground}
                  coverBusy={coverBusy}
                  coverError={coverError}
                  vinylBusy={vinylBusy}
                  vinylError={vinylError}
                  backgroundBusy={backgroundBusy}
                  backgroundError={backgroundError}
                />
              </div>
            </div>
          </div>
        ) : (
          <ArchitectureView />
        )}
      </main>
    </div>
  );
}
