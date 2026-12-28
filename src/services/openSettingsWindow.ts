import { WebviewWindow } from '@tauri-apps/api/webviewWindow';

let openingSettingsWindow: Promise<WebviewWindow> | null = null;

export function openSettingsWindow(): Promise<WebviewWindow> {
  if (openingSettingsWindow) return openingSettingsWindow;

  const opening = (async () => {
    const existingWindow = await WebviewWindow.getByLabel('settings');
    if (existingWindow) {
      await existingWindow.show();
      await existingWindow.setFocus();
      return existingWindow;
    }

    const settingsWindow = new WebviewWindow('settings', {
      url: '/?window=settings',
      title: 'Widget Settings',
      width: 440,
      height: 760,
      minWidth: 400,
      minHeight: 600,
      center: true,
      decorations: true,
      transparent: false,
      resizable: true,
    });

    await new Promise<void>((resolve, reject) => {
      settingsWindow.once('tauri://created', () => resolve());
      settingsWindow.once('tauri://error', (event) => reject(event.payload));
    });

    await settingsWindow.setFocus();
    return settingsWindow;
  })();

  openingSettingsWindow = opening;
  void opening.then(
    () => {
      openingSettingsWindow = null;
    },
    () => {
      openingSettingsWindow = null;
    },
  );
  return opening;
}
