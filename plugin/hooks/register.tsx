import type { ModApi, Timer } from 'claude-code';
import {
  type BandMode,
  type SessionTrackerState,
  type ToastMemory,
  bandFingerprint,
  createSessionState,
  evaluateThresholdToasts,
  formatBandRows,
  formatSlashReport,
  parseBandModeArg,
  parseLiveJson,
  recordStepUsage,
  recordTurnComplete,
} from './core-logic.js';

const STORE_BAND_MODE = 'tokentally.bandMode';
const STORE_TOASTS = 'tokentally.toastsFired';
const POLL_MS = 5000;

function joinPath(base: string, ...parts: string[]): string {
  const sep = base.includes('\\') ? '\\' : '/';
  return [base.replace(/[\\/]+$/, ''), ...parts].join(sep);
}

/** Swallows a failure whether `fn` throws or returns a rejecting promise; never calls `.catch` on a non-promise. */
function safely(fn: () => unknown): void {
  try {
    const r = fn();
    if (r && typeof (r as PromiseLike<unknown>).then === 'function') {
      (r as PromiseLike<unknown>).then(undefined, () => undefined);
    }
  } catch {
    // the band redraws on the next event
  }
}

/** `$.ui.invalidate` returns void in the mod runtime. */
function safeInvalidate($: ModApi): void {
  safely(() => $.ui.invalidate('ui.render'));
}

/** `$.ui.toast` returns void in the mod runtime. */
function safeToast($: ModApi, text: string): void {
  safely(() => $.ui.toast(text));
}

/** `$.clock.now()` resolves milliseconds since the epoch. */
async function nowOf($: ModApi): Promise<number> {
  try {
    return await $.clock.now();
  } catch {
    return Date.now();
  }
}

/** `$.session.id()` resolves the session's id (the transcript file's name). */
async function sessionIdOf($: ModApi): Promise<string | null> {
  try {
    const id = await $.session.id();
    return typeof id === 'string' && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

async function dataDirOf($: ModApi): Promise<string | null> {
  const overrideDir = await $.env.get('TOKENTALLY_DATA_DIR').catch(() => undefined);
  const home =
    (await $.env.get('HOME').catch(() => undefined)) ||
    (await $.env.get('USERPROFILE').catch(() => undefined));
  return overrideDir || (home ? joinPath(home, '.tokentally') : null);
}

/**
 * After `/clear` the process goes on under a new session id and no `session.start` fires,
 * so a changed id starts fresh per-session counters (tokens, value, turns, agent time).
 */
async function syncSession(state: SessionTrackerState, $: ModApi): Promise<void> {
  const id = await sessionIdOf($);
  if (!id || id === state.sessionId) return;
  const keep = {
    cwd: state.cwd,
    live: state.live,
    bandMode: state.bandMode,
    toastsFired: state.toastsFired,
  };
  Object.assign(state, createSessionState(id, keep.cwd), keep);
}

async function refreshLiveAndToasts(
  state: SessionTrackerState,
  $: ModApi,
  dataDir: string,
  nowMs: number
): Promise<void> {
  const raw = await $.fs.read(joinPath(dataDir, 'live.json')).catch(() => null);
  state.live = parseLiveJson(raw);
  const check = evaluateThresholdToasts(state.toastsFired, state.live, Math.floor(nowMs / 1000));
  if (check.changed) {
    state.toastsFired = check.updated;
    await $.store.set(STORE_TOASTS, check.updated).catch(() => undefined);
  }
  for (const msg of check.toasts) safeToast($, msg);
}

export function register(
  on: (event: string, matcherOrHandler: unknown, maybeHandler?: unknown) => void
): void {
  const state = createSessionState();
  let lastFingerprint = '';
  let poll: Timer | null = null;

  on(
    'session.start',
    async ($: ModApi, e: { cwd?: string }, next: (ev: unknown) => Promise<unknown>) => {
      if (e?.cwd) state.cwd = e.cwd;
      const id = await sessionIdOf($);
      if (id) state.sessionId = id;

      const storedMode = await $.store.get(STORE_BAND_MODE).catch(() => undefined);
      if (storedMode === 'compact' || storedMode === 'detail' || storedMode === 'off') {
        state.bandMode = storedMode as BandMode;
      }
      const storedToasts = await $.store.get(STORE_TOASTS).catch(() => undefined);
      if (storedToasts && typeof storedToasts === 'object') {
        state.toastsFired = storedToasts as ToastMemory;
      }

      await $.command
        .register({
          name: 'tally',
          description:
            'Show TokenTally usage summary or toggle band: /tally band compact|detail|off',
        })
        .catch((err: unknown) => {
          safeToast(
            $,
            `TokenTally: the /tally command couldn't be registered: ${err instanceof Error ? err.message : String(err)}`
          );
        });

      const dataDir = await dataDirOf($);
      if (dataDir) {
        const nowMs = await nowOf($);
        await refreshLiveAndToasts(state, $, dataDir, nowMs);
        lastFingerprint = bandFingerprint(state, 120, nowMs);
        safeInvalidate($);
      }

      // A reload runs session.start again: stop the previous poll first.
      poll?.cancel();
      poll = $.clock.every(POLL_MS, async () => {
        try {
          const dir = await dataDirOf($);
          if (!dir) return;
          const nowMs = await nowOf($);
          await refreshLiveAndToasts(state, $, dir, nowMs);
          const fp = bandFingerprint(state, 120, nowMs);
          if (fp !== lastFingerprint) {
            lastFingerprint = fp;
            safeInvalidate($);
          }
        } catch {
          // Keep timer resilient if host fs or clock transiently errors
        }
      });

      return next(e);
    }
  );

  on(
    'turn.step',
    async function* (
      $: ModApi,
      e: { agentId?: string; model?: string },
      next: (
        ev: unknown
      ) => AsyncGenerator<unknown, { usage?: Record<string, unknown> | null } | undefined>
    ) {
      await syncSession(state, $);
      const result = yield* next(e);
      if (result?.usage) {
        recordStepUsage(state, result.usage, e?.agentId, e?.model);
        const fp = bandFingerprint(state, 120, await nowOf($));
        if (fp !== lastFingerprint) {
          lastFingerprint = fp;
          safeInvalidate($);
        }
      }
      return result;
    }
  );

  on(
    'turn.complete',
    async (
      $: ModApi,
      e: {
        durationMs?: number;
        usage?: Record<string, unknown>;
        reason?: string;
        cwd?: string;
        agentId?: string;
      },
      next: (ev: unknown) => Promise<unknown>
    ) => {
      await syncSession(state, $);
      const nowMs = await nowOf($);
      const record = recordTurnComplete(state, {
        durationMs: e?.durationMs,
        usage: e?.usage,
        reason: e?.reason,
        cwd: e?.cwd,
        agentId: e?.agentId,
        nowIso: new Date(nowMs).toISOString(),
      });

      const dataDir = await dataDirOf($);
      if (dataDir) {
        try {
          // `$.fs.write` creates the file and its directories as needed.
          const turnsPath = joinPath(dataDir, 'turns.jsonl');
          // A read that fails on a file that exists (over 4 MiB, locked, ...) must not
          // rewrite the history as one line: skip the write instead.
          const existing = await $.fs
            .read(turnsPath)
            .catch(async () => ((await $.fs.exists(turnsPath).catch(() => true)) ? null : ''));
          if (existing !== null) {
            await $.fs.write(turnsPath, `${existing}${JSON.stringify(record)}\n`);
          }
        } catch {
          // Do not disrupt the active session if disk append fails
        }
        await refreshLiveAndToasts(state, $, dataDir, nowMs);
      }

      lastFingerprint = bandFingerprint(state, 120, nowMs);
      safeInvalidate($);
      return next(e);
    }
  );

  on(
    'ui.render',
    { component: 'AbovePrompt' },
    async (
      $: ModApi,
      e: { props?: { bodyColumns?: number } },
      next: (ev: unknown) => Promise<unknown>
    ) => {
      if (state.bandMode === 'off') {
        return next(e);
      }
      const cols = e?.props?.bodyColumns ?? 80;
      const rows = formatBandRows(state, cols, await nowOf($));
      if (rows.length === 0) return next(e);

      const { Box, Text } = $.ui.resolve(e) as {
        Box: unknown;
        Text: unknown;
      };
      const B = Box as (props: Record<string, unknown>) => unknown;
      const T = Text as (props: Record<string, unknown>) => unknown;

      return (
        <B flexDirection="column">
          {rows.map((segments) => (
            <B key={segments.map((s) => s.text).join('|')} flexDirection="row" gap={1}>
              {segments.map((seg, segIdx) => (
                <T key={seg.text} color={seg.color}>
                  {segIdx > 0 ? `│ ${seg.text}` : seg.text}
                </T>
              ))}
            </B>
          ))}
        </B>
      );
    }
  );

  on('command.run', { command: 'tally' }, async ($: ModApi, e: { args?: string }) => {
    try {
      // CommandRunInput.args: "Everything after the name, as typed" (engine types)
      const parsed = parseBandModeArg(typeof e?.args === 'string' ? e.args : '');
      if (parsed.kind === 'error') {
        return { text: parsed.message };
      }
      if (parsed.kind === 'band') {
        state.bandMode = parsed.mode;
        await $.store.set(STORE_BAND_MODE, parsed.mode).catch(() => undefined);
        lastFingerprint = bandFingerprint(state, 120, await nowOf($));
        safeInvalidate($);
        return { text: `TokenTally band mode set to ${parsed.mode}.` };
      }
      const dataDir = await dataDirOf($);
      if (dataDir) {
        const raw = await $.fs.read(joinPath(dataDir, 'live.json')).catch(() => null);
        state.live = parseLiveJson(raw);
      }
      return { text: formatSlashReport(state, await nowOf($)) };
    } catch (err) {
      return { text: `TokenTally error: ${err instanceof Error ? err.message : String(err)}` };
    }
  });
}
