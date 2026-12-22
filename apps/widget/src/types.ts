export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
}

export interface Totals {
  usage: Usage;
  cost: { totalCost: number };
  agentTimeSeconds: number;
  timeSource: string;
}

export interface WidgetSnapshot {
  updatedAt: string;
  readingUpdatedAt: string | null;
  today: Totals;
  thisWeek: Totals;
  sessionPercentage: number | null;
  sessionResetsAt: number | null;
  weekPercentage: number | null;
  weekResetsAt: number | null;
  topProjects: [string, number][];
  gatewaySessions: number;
  stale: boolean;
  error: string | null;
}

export interface Settings {
  warnThreshold: number;
  critThreshold: number;
  showPill: boolean;
  pillX: number | null;
  pillY: number | null;
  theme: 'system' | 'dark' | 'light';
  notificationsEnabled: boolean;
  launchAtLogin: boolean;
  includeGatewayInCost: boolean;
}
