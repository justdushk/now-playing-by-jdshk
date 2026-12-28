import { useEffect, useRef, type ReactNode } from 'react';
import { LogicalSize } from '@tauri-apps/api/dpi';
import { getCurrentWindow } from '@tauri-apps/api/window';

interface WidgetWindowShellProps {
  children: ReactNode;
  clickThroughNotice?: string | null;
  clickThroughActive?: boolean;
}

export function WidgetWindowShell({
  children,
  clickThroughNotice,
  clickThroughActive = false,
}: WidgetWindowShellProps) {
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;

    const currentWindow = getCurrentWindow();
    let active = true;
    let resizing = false;
    let pendingSize: { width: number; height: number } | null = null;
    let lastRequested = '';

    const applyPendingSizes = async () => {
      if (resizing) return;
      resizing = true;
      try {
        while (active && pendingSize) {
          const nextSize = pendingSize;
          pendingSize = null;
          await currentWindow.setSize(new LogicalSize(nextSize.width, nextSize.height));
        }
      } catch (error) {
        console.error('Failed to resize widget window:', error);
      } finally {
        resizing = false;
        if (active && pendingSize) void applyPendingSizes();
      }
    };

    const resizeToContent = () => {
      // getBoundingClientRect includes the visual size after the widget's CSS zoom.
      const bounds = content.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return;

      // Keep only 8px per side for cover/vinyl shadows and anti-aliasing.
      const nextSize = {
        width: Math.ceil(bounds.width + 16),
        height: Math.ceil(bounds.height + 16),
      };
      const sizeKey = `${nextSize.width}x${nextSize.height}`;
      if (sizeKey === lastRequested) return;
      lastRequested = sizeKey;
      pendingSize = nextSize;
      void applyPendingSizes();
    };

    const observer = new ResizeObserver(() => resizeToContent());
    observer.observe(content);
    resizeToContent();

    return () => {
      active = false;
      observer.disconnect();
    };
  }, []);

  return (
    <main
      className="widget-window-shell"
      data-tauri-drag-region={!clickThroughActive ? '' : undefined}
    >
      {clickThroughNotice && (
        <div role="status" className="widget-window-notice">
          {clickThroughNotice}
        </div>
      )}
      <div
        ref={contentRef}
        className="widget-window-content"
        data-tauri-drag-region={!clickThroughActive ? '' : undefined}
      >
        {children}
      </div>
    </main>
  );
}
