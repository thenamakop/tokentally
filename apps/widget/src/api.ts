import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { LogicalSize, getCurrentWindow } from '@tauri-apps/api/window';
import type { Settings, WidgetSnapshot } from './types';

const IS_MOCK = Boolean(import.meta.env.VITE_MOCK);

export async function getSnapshot(): Promise<WidgetSnapshot> {
  if (IS_MOCK) {
    const { getMockSnapshot } = await import('./mock');
    return getMockSnapshot();
  }
  return invoke<WidgetSnapshot>('get_snapshot');
}

export async function refreshNow(): Promise<WidgetSnapshot> {
  if (IS_MOCK) {
    const { getMockSnapshot } = await import('./mock');
    return getMockSnapshot();
  }
  return invoke<WidgetSnapshot>('refresh_now');
}

export async function getSettings(): Promise<Settings> {
  if (IS_MOCK) {
    const { getMockSettings } = await import('./mock');
    return getMockSettings();
  }
  return invoke<Settings>('get_settings');
}

export async function getDataDir(): Promise<string> {
  if (IS_MOCK) {
    const { getMockDataDir } = await import('./mock');
    return getMockDataDir();
  }
  return invoke<string>('get_data_dir');
}

export async function updateSettings(settings: Settings): Promise<void> {
  if (IS_MOCK) {
    const { saveMockSettings } = await import('./mock');
    saveMockSettings(settings);
    return;
  }
  await invoke('update_settings', { settings });
}

export async function togglePill(): Promise<boolean> {
  if (IS_MOCK) {
    const { getMockSettings, saveMockSettings } = await import('./mock');
    const showPill = !getMockSettings().showPill;
    saveMockSettings({ ...getMockSettings(), showPill });
    return showPill;
  }
  return invoke<boolean>('toggle_pill');
}

/** Shrinks the pill's window to the pill, so no invisible strip beside it catches clicks. */
export async function fitPillWindow(pillWidth: number): Promise<void> {
  if (IS_MOCK) return;
  // .pill-wrap pads 2px a side; 48 is the pill window height in tauri.conf.json
  await getCurrentWindow().setSize(new LogicalSize(Math.ceil(pillWidth) + 4, 48));
}

export async function showPopover(): Promise<void> {
  if (IS_MOCK) {
    const { recordMockCall } = await import('./mock');
    recordMockCall('showPopover');
    return;
  }
  await invoke('show_popover');
}

/** Hands the mouse to the system, which moves the pill until the button is released. */
export async function startPillDrag(): Promise<void> {
  if (IS_MOCK) {
    const { recordMockCall } = await import('./mock');
    recordMockCall('startPillDrag');
    return;
  }
  await getCurrentWindow().startDragging();
}

export async function hidePopover(): Promise<void> {
  if (IS_MOCK) return;
  await invoke('hide_popover');
}

/** Tells the app this window has rendered, so it can be shown without a see-through flash. */
export async function windowReady(): Promise<void> {
  if (IS_MOCK) return;
  await invoke('window_ready');
}

export async function onSnapshotUpdated(
  handler: (snap: WidgetSnapshot) => void
): Promise<() => void> {
  if (IS_MOCK) return () => {};
  return listen<WidgetSnapshot>('tokentally://updated', (event) => {
    handler(event.payload);
  });
}

/** Fires in both windows after any settings change, whichever window or tray item made it. */
export async function onSettingsUpdated(
  handler: (settings: Settings) => void
): Promise<() => void> {
  if (IS_MOCK) {
    const { onMockSettings } = await import('./mock');
    return onMockSettings(handler);
  }
  return listen<Settings>('tokentally://settings', (event) => {
    handler(event.payload);
  });
}
