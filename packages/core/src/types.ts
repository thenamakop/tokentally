export type ModelKind = 'anthropic' | 'synthetic' | 'gateway';

export type PriceStatus = 'exact' | 'estimated' | 'unpriced' | 'gateway' | 'synthetic';

export interface CacheCreationDetail {
  readonly ephemeral_5m_input_tokens?: number;
  readonly ephemeral_1h_input_tokens?: number;
}

export interface TranscriptUsage {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_creation_input_tokens?: number;
  readonly cache_read_input_tokens?: number;
  readonly cache_creation?: CacheCreationDetail;
  readonly inference_geo?: string;
  /** `"fast"` or `"standard"` per the Messages API fast-mode docs. */
  readonly speed?: string;
}

export interface TranscriptMessage {
  readonly id?: string;
  readonly model?: string;
  readonly usage?: TranscriptUsage;
  readonly content?: unknown;
}

export interface TranscriptEntry {
  readonly id?: string;
  readonly uuid?: string;
  readonly requestId?: string;
  readonly type?: string;
  readonly message?: TranscriptMessage;
  readonly timestamp?: string;
  readonly sessionId?: string;
  readonly cwd?: string;
  readonly durationMs?: number;
  readonly agentId?: string;
  readonly sourcePath?: string;
}

export interface TierPrice {
  readonly input: number | null;
  readonly output: number | null;
  readonly cacheWrite5m?: number | null;
  readonly cacheWrite1h?: number | null;
  readonly cacheRead?: number | null;
}

export interface Price extends TierPrice {
  /** Applied once per category when `inference_geo === "us"`; null for models before 4.6. */
  readonly usGeoMultiplier?: number | null;
  readonly tierThresholdTokens?: number;
  readonly overTier?: TierPrice;
  /** Rates used when `usage.speed === "fast"`. */
  readonly fast?: TierPrice;
  /** Cache-read fallback as a share of input, only used when `cacheRead` is missing. */
  readonly cacheReadMultiplier?: number;
  readonly unverifiedId?: boolean;
}

export interface Pricing {
  readonly unit: 'usd_per_million_tokens';
  readonly asOf: string;
  readonly source: string;
  readonly models: Record<string, Price | null>;
  /** Exact non-canonical ids (dated snapshots) to canonical `models` keys. */
  readonly aliases?: Record<string, string>;
  /** Family name to that family's newest model id. */
  readonly familyFallbacks?: Record<string, string>;
}

export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheCreationTokens: number;
  readonly cacheCreation5mTokens: number;
  readonly cacheCreation1hTokens: number;
  readonly cacheReadTokens: number;
  readonly totalTokens: number;
}

export interface Cost {
  readonly inputCost: number;
  readonly outputCost: number;
  readonly cacheCreationCost: number;
  readonly cacheReadCost: number;
  readonly totalCost: number;
  readonly currency: 'USD';
  readonly estimated: boolean;
  readonly unpriced: boolean;
  readonly excludedGateway: boolean;
  /** True when fast-mode rates were applied. Optional so existing Cost literals stay valid. */
  readonly fast?: boolean;
}

export interface AgentTime {
  readonly durationMs: number;
  readonly seconds: number;
  readonly minutes: number;
  readonly source: 'turns' | 'api' | 'none';
}

export interface Aggregated {
  readonly sessionId: string;
  readonly project: string;
  readonly model: string;
  readonly modelKind: ModelKind;
  readonly gateway: boolean;
  readonly priceStatus: PriceStatus;
  readonly day: string;
  readonly week: string;
  readonly fiveHourBlock: string;
  readonly timestamp: string | null;
  readonly usage: Usage;
  readonly cost: Cost;
  readonly time: AgentTime;
  readonly count: number;
}

export interface BucketKey {
  readonly day?: boolean;
  readonly week?: boolean;
  readonly session?: boolean;
  readonly project?: boolean;
  readonly model?: boolean;
  readonly fiveHourBlock?: boolean;
}

export interface Totals {
  readonly usage: Usage;
  readonly cost: Cost;
  readonly time: AgentTime;
  readonly count: number;
  readonly gatewayCount: number;
  readonly gatewaySessions: number;
  readonly syntheticCount: number;
  readonly estimatedCount: number;
  readonly unpricedModels: readonly string[];
  readonly skippedLines: number;
}

export interface RateLimitWindow {
  readonly used_percentage: number;
  readonly resets_at: number;
}

export interface RateLimits {
  readonly five_hour?: RateLimitWindow;
  readonly seven_day?: RateLimitWindow;
}

export interface StatusLinePayload {
  readonly session_id?: string;
  readonly transcript_path?: string;
  readonly cwd?: string;
  readonly model?: { readonly id?: string; readonly display_name?: string };
  readonly cost?: {
    readonly total_cost_usd?: number;
    readonly total_duration_ms?: number;
    readonly total_api_duration_ms?: number;
    readonly total_lines_added?: number;
    readonly total_lines_removed?: number;
  };
  readonly context_window?: {
    readonly total_input_tokens?: number;
    readonly total_output_tokens?: number;
    readonly used_percentage?: number;
    readonly current_usage?: {
      readonly input_tokens?: number;
      readonly output_tokens?: number;
      readonly cache_creation_input_tokens?: number;
      readonly cache_read_input_tokens?: number;
    };
  };
  readonly exceeds_200k_tokens?: boolean;
  readonly rate_limits?: RateLimits;
}

export interface LiveSnapshot extends StatusLinePayload {
  readonly schemaVersion: 1;
  readonly updatedAt: string;
  readonly modelKind: ModelKind;
  readonly gateway: boolean;
}

export interface TurnRecord {
  readonly schemaVersion: 1;
  readonly timestamp: string;
  readonly session_id: string;
  readonly project: string;
  readonly model: string;
  readonly modelKind: ModelKind;
  readonly gateway: boolean;
  readonly isSubagent: boolean;
  readonly agentId?: string;
  readonly reason?: string;
  readonly durationMs: number;
  readonly usage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheCreationTokens: number;
    readonly cacheReadTokens: number;
  };
  readonly costUsd: number | null;
  readonly estimated: boolean;
}

export interface FileIndexEntry {
  readonly offset: number;
  readonly size: number;
  readonly mtimeMs: number;
  readonly ino?: number;
  readonly seenKeys: readonly string[];
  readonly buckets: readonly Aggregated[];
  readonly skippedMalformed: number;
  readonly skippedDuplicates: number;
}

export interface IndexState {
  readonly schemaVersion: 1;
  readonly pricingHash: string;
  readonly timeZone: string;
  readonly files: Record<string, FileIndexEntry>;
}

export interface WalkError {
  readonly path: string;
  readonly code?: string;
  readonly message: string;
}

export interface WalkResult {
  readonly files: string[];
  readonly errors: WalkError[];
}

export interface ReadResult {
  readonly entries: TranscriptEntry[];
  readonly endOffset: number;
  readonly skippedMalformed: number;
  readonly skippedDuplicates: number;
  readonly seenKeys: Set<string>;
}
