import subFixture from '../../../fixtures/statusline-subscription.json';
import type { Settings, WidgetSnapshot } from './types';

const STORAGE_KEY = 'tokentally.mockSettings';

export const DEFAULT_MOCK_SETTINGS: Settings = {
  warnThreshold: 50,
  critThreshold: 80,
  showPill: true,
  pillX: 100,
  pillY: 100,
  theme: 'dark',
  notificationsEnabled: true,
  launchAtLogin: false,
  includeGatewayInCost: false,
};

export function getMockDataDir(): string {
  return new URLSearchParams(window.location.search).get('dataDir') ?? '~/.tokentally';
}

export function getMockSettings(): Settings {
  const params = new URLSearchParams(window.location.search);
  const themeParam = params.get('theme');
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Settings;
      if (themeParam === 'light' || themeParam === 'dark' || themeParam === 'system') {
        return { ...parsed, theme: themeParam };
      }
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  if (themeParam === 'light' || themeParam === 'dark' || themeParam === 'system') {
    return { ...DEFAULT_MOCK_SETTINGS, theme: themeParam };
  }
  return DEFAULT_MOCK_SETTINGS;
}

export function saveMockSettings(settings: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    // browsers send 'storage' to the other pages only; the app's event reaches every window
    window.dispatchEvent(new Event('storage'));
  } catch {
    // ignore
  }
}

export function onMockSettings(handler: (settings: Settings) => void): () => void {
  const onStorage = () => handler(getMockSettings());
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

export function getMockSnapshot(): WidgetSnapshot {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mock') ?? 'subscription';
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);

  const base: WidgetSnapshot = {
    updatedAt: new Date(nowMs).toISOString(),
    readingUpdatedAt: new Date(nowMs - 3 * 60_000).toISOString(),
    today: {
      usage: {
        // fresh input/output, as the real snapshot sums them (total_* is the context size)
        inputTokens: subFixture.context_window.current_usage.input_tokens,
        outputTokens: subFixture.context_window.current_usage.output_tokens,
        cacheCreationTokens: subFixture.context_window.current_usage.cache_creation_input_tokens,
        cacheReadTokens: subFixture.context_window.current_usage.cache_read_input_tokens,
      },
      cost: { totalCost: subFixture.cost.total_cost_usd },
      agentTimeSeconds: Math.floor(subFixture.cost.total_duration_ms / 1000),
      timeSource: 'turns',
    },
    thisWeek: {
      usage: {
        inputTokens: 145_200,
        outputTokens: 12_400,
        cacheCreationTokens: 89_000,
        cacheReadTokens: 412_000,
      },
      cost: { totalCost: 1.42 },
      agentTimeSeconds: 2280,
      timeSource: 'turns',
    },
    sessionPercentage: subFixture.rate_limits.five_hour.used_percentage,
    sessionResetsAt: nowSec + 2 * 3600 + 10 * 60,
    weekPercentage: subFixture.rate_limits.seven_day.used_percentage,
    weekResetsAt: nowSec + 3 * 86_400 + 5 * 3600,
    topProjects: [
      ['claude_usage_tracker', 412_000],
      ['personal-blog', 84_500],
      ['work-api', 61_200],
      ['experiment-lab', 28_400],
      ['docs-site', 11_900],
    ],
    gatewaySessions: 2,
    stale: false,
    error: null,
  };

  if (mode === 'design') {
    // the design reference's figures (49% / 46%, $42.65), with generic project names
    return {
      ...base,
      readingUpdatedAt: new Date(nowMs - 13 * 60_000).toISOString(),
      today: {
        usage: {
          inputTokens: 6_200_000,
          outputTokens: 637_000,
          cacheCreationTokens: 2_700_000,
          cacheReadTokens: 156_100_000,
        },
        cost: { totalCost: 42.65 },
        agentTimeSeconds: 180,
        timeSource: 'turns',
      },
      sessionPercentage: 49,
      sessionResetsAt: nowSec + 3 * 3600 + 7 * 60 + 30,
      weekPercentage: 46,
      weekResetsAt: nowSec + 4 * 86_400,
      topProjects: [
        ['portfolio-site', 1_503_300_000],
        ['voice-workbench', 1_362_400_000],
        ['voice-workbench-gates', 549_200_000],
        ['claude_usage_tracker', 199_400_000],
        ['scripts', 70_500_000],
      ],
      gatewaySessions: 87,
    };
  }
  if (mode === 'gateway') {
    return {
      ...base,
      sessionPercentage: null,
      sessionResetsAt: null,
      weekPercentage: null,
      weekResetsAt: null,
      gatewaySessions: 4,
    };
  }
  if (mode === 'warn') {
    return { ...base, sessionPercentage: 65.0, weekPercentage: 54.0 };
  }
  if (mode === 'crit') {
    return { ...base, sessionPercentage: 88.0, weekPercentage: 96.0 };
  }
  if (mode === 'stale') {
    return {
      ...base,
      readingUpdatedAt: new Date(nowMs - 45 * 60_000).toISOString(),
      stale: true,
    };
  }
  if (mode === 'reset') {
    return {
      ...base,
      sessionPercentage: 72.0,
      sessionResetsAt: nowSec - 120,
      weekPercentage: 41.2,
      weekResetsAt: nowSec + 3 * 86_400,
    };
  }

  return base;
}

/** Notes a call the browser can't carry out, on <html data-mock-calls>, for the e2e tests to read. */
export function recordMockCall(name: string): void {
  const data = document.documentElement.dataset;
  data.mockCalls = data.mockCalls ? `${data.mockCalls} ${name}` : name;
}
