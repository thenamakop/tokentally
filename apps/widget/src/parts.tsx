import { useEffect, useRef, useState } from 'react';
import {
  effectiveWindow,
  formatAge,
  formatCountdown,
  formatDurationShort,
  formatUsd,
  isoWeek,
  thresholdLevel,
  toLocalDate,
} from 'tokentally-core/browser';
import { version } from '../package.json';
import { fitPillWindow, getDataDir } from './api';
import type { Settings, Totals, WidgetSnapshot } from './types';

export type Tone = 'ok' | 'warn' | 'crit';

export function toneOf(pct: number | null, warn: number, crit: number): Tone {
  const lvl = thresholdLevel(pct, warn, crit);
  return lvl === 'crit' || lvl === 'warn' ? lvl : 'ok';
}

/** 1.50B / 165.6M / 637k / 12.4k / 950 (the design's receipt figures). */
export function formatTokens(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 999_950_000) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 999_500) return `${(n / 1e6).toFixed(1)}M`;
  if (abs >= 99_950) return `${Math.round(n / 1e3)}k`;
  if (abs >= 1_000) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(n));
}

/** Displayed percentage for a window: floored, 0 once `resets_at` has passed, null when unknown. */
export function windowState(pct: number | null, resetsAt: number | null, nowSec: number) {
  if (pct === null) return { pct: null, expired: false };
  const eff =
    resetsAt !== null
      ? effectiveWindow({ used_percentage: pct, resets_at: resetsAt }, nowSec)
      : null;
  return { pct: Math.floor(eff ? eff.usedPercentage : pct), expired: Boolean(eff?.expired) };
}

export function resetText(resetsAt: number | null, expired: boolean, nowSec: number): string {
  if (expired) return 'reset';
  if (resetsAt === null) return 'no limit data';
  const cd = formatCountdown(resetsAt, nowSec);
  return resetsAt - nowSec < 86_400 ? `resets in ${cd}` : `resets ${cd.toLowerCase()}`;
}

/** The 4-stroke tally mark; the dark square reads on both themes, like the app icon. */
export function Mark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1024 1024" aria-hidden="true">
      <rect width="1024" height="1024" rx="232" fill="#29251D" />
      <g stroke="#F2EDE3" strokeWidth="76" strokeLinecap="round">
        <line x1="318" y1="300" x2="310" y2="724" />
        <line x1="440" y1="292" x2="436" y2="732" />
        <line x1="562" y1="300" x2="566" y2="724" />
        <line x1="684" y1="294" x2="692" y2="730" />
      </g>
      <line
        x1="236"
        y1="664"
        x2="790"
        y2="380"
        stroke="#D4F542"
        strokeWidth="84"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Groups of four ticks with a fifth slashed across; decorative, the number beside it carries the meaning. */
export function TallyMeter({
  pct,
  groups,
  tone,
  small,
  testId,
}: {
  pct: number | null;
  groups: number;
  tone: Tone;
  small?: boolean;
  testId?: string;
}) {
  const perTick = 100 / (groups * 5);
  const on = pct === null ? 0 : Math.min(groups * 5, Math.round(pct / perTick));
  return (
    <div
      aria-hidden="true"
      className={small ? 'tally small' : 'tally'}
      data-tone={tone}
      data-filled={on}
      data-testid={testId}
    >
      {Array.from({ length: groups }, (_, g) => g).map((g) => (
        <div className="tally-group" key={g}>
          {[0, 1, 2, 3].map((i) => (
            <span className="tick" key={i} data-on={g * 5 + i < on} />
          ))}
          {on >= g * 5 + 5 ? <span className="slash" /> : null}
        </div>
      ))}
    </div>
  );
}

export function LimitRow({
  label,
  percentage,
  resetsAt,
  nowSec,
  warn,
  crit,
  testId,
}: {
  label: string;
  percentage: number | null;
  resetsAt: number | null;
  nowSec: number;
  warn: number;
  crit: number;
  testId: string;
}) {
  const w = windowState(percentage, resetsAt, nowSec);
  return (
    <div className="limit" data-testid={testId}>
      <div className="limit-meta">
        <span className="label">{label}</span>
        <span className="limit-reset">{resetText(resetsAt, w.expired, nowSec)}</span>
      </div>
      <div className="limit-main">
        <span className="big-pct">
          {w.pct !== null ? w.pct : '--'}
          <small>%</small>
        </span>
        <TallyMeter
          pct={w.pct}
          groups={4}
          tone={toneOf(w.pct, warn, crit)}
          testId={`${testId}-meter`}
        />
      </div>
    </div>
  );
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onPick,
  className,
}: {
  label: string;
  options: [T, string][];
  value: T;
  onPick: (v: T) => void;
  className?: string;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a pressed-button group, as in the reference
    <div role="group" aria-label={label} className={`segmented ${className ?? ''}`}>
      {options.map(([id, text]) => (
        <button key={id} type="button" aria-pressed={value === id} onClick={() => onPick(id)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export type Range = 'today' | 'week';

export function RangeSwitch({ value, onPick }: { value: Range; onPick: (r: Range) => void }) {
  return (
    <Segmented
      label="Range"
      className="range"
      options={[
        ['today', 'today'],
        ['week', 'this week'],
      ]}
      value={value}
      onPick={onPick}
    />
  );
}

// today = local calendar day, week = ISO week from Monday (transcripts.rs:604-606, 664, 672)
function stubText(range: Range, nowMs: number): string {
  const d = new Date(nowMs);
  if (range === 'week') {
    const wk = Number(isoWeek(toLocalDate(d)).split('-W')[1]);
    return `week ${wk} · since mon`;
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `today · ${get('weekday')} ${get('day')} ${get('month')}`.toLowerCase();
}

export function Receipt({ range, totals, nowMs }: { range: Range; totals: Totals; nowMs: number }) {
  const u = totals.usage;
  const total = u.inputTokens + u.outputTokens + u.cacheCreationTokens + u.cacheReadTokens;
  const lines: [string, number][] = [
    ['in', u.inputTokens],
    ['out', u.outputTokens],
    ['cache write', u.cacheCreationTokens],
    ['cache read', u.cacheReadTokens],
  ];
  // agent time: turns.jsonl ("turns"), else transcript durationMs ("api"), else none (transcripts.rs:464-476, 691)
  const agent =
    totals.timeSource === 'none' ? '--' : formatDurationShort(totals.agentTimeSeconds * 1000);
  return (
    <div className="receipt" data-testid="receipt">
      <div className="receipt-stub label" data-testid="receipt-stub">
        <span>{stubText(range, nowMs)}</span>
        <span>tokens</span>
      </div>
      {lines.map(([k, v]) => (
        <div className="receipt-line" key={k}>
          <span className="k">{k}</span>
          <span className="leader" />
          <span>{formatTokens(v)}</span>
        </div>
      ))}
      <div className="receipt-total">
        <span>total</span>
        <span>{formatTokens(total)}</span>
      </div>
      <div className="receipt-value">
        <span className="value" data-testid="value-line">
          <span className="approx">≈ </span>
          {formatUsd(totals.cost.totalCost)}
        </span>
        <span className="agent">agent {agent}</span>
      </div>
      <p className="footnote" data-testid="footnote">
        what this usage would cost at API prices. on a subscription you pay a flat fee instead.
        {totals.timeSource === 'turns'
          ? ' agent time counts turns logged since the tokentally plugin was installed.'
          : ''}
      </p>
    </div>
  );
}

export function ProjectList({ projects }: { projects: [string, number][] }) {
  const top = projects.slice(0, 5);
  const max = Math.max(1, ...top.map(([, v]) => v));
  return (
    <section className="projects" aria-label="Top projects">
      <div className="projects-head label">
        <span>top projects</span>
        {/* topProjects sums every transcript on disk, any date (transcripts.rs:680) */}
        <span>all transcripts</span>
      </div>
      {top.length === 0 ? (
        <div className="empty">
          no transcripts found yet. start a Claude Code session to see projects here.
        </div>
      ) : (
        <ul className="project-list">
          {top.map(([name, v]) => (
            <li className="project" key={name}>
              <div className="project-row">
                <span className="project-name">{name}</span>
                <span className="project-v mono">{formatTokens(v)}</span>
              </div>
              <div className="bar">
                <div style={{ width: `${((v / max) * 100).toFixed(1)}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Pill({
  snapshot,
  settings,
  nowSec,
}: {
  snapshot: WidgetSnapshot;
  settings: Settings;
  nowSec: number;
}) {
  const wins: [string, number | null, number | null][] = [
    ['5h', snapshot.sessionPercentage, snapshot.sessionResetsAt],
    ['wk', snapshot.weekPercentage, snapshot.weekResetsAt],
  ];
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // refit when the width changes: "--" to "100%", or the fonts arriving
    const observer = new ResizeObserver(() => void fitPillWindow(el.getBoundingClientRect().width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="pill" data-testid="pill" ref={ref}>
      <Mark size={20} />
      {wins.map(([label, pct, resetsAt]) => {
        const w = windowState(pct, resetsAt, nowSec);
        const tone = toneOf(w.pct, settings.warnThreshold, settings.critThreshold);
        return (
          <div className="pill-win" key={label} data-testid={`pill-${label}`}>
            <span className="pill-label">{label}</span>
            <TallyMeter pct={w.pct} groups={2} tone={tone} small testId={`pill-${label}-meter`} />
            <span className="pill-pct" data-tone={tone}>
              {w.pct !== null ? `${w.pct}%` : '--'}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function NumberField({
  label,
  value,
  testId,
  onCommit,
}: {
  label: string;
  value: number;
  testId: string;
  onCommit: (n: number) => void;
}) {
  // what is being typed stays local until blur or Enter: saving each keystroke refilled a cleared
  // field, and typing 75 would save 7 on the way and could fire a red alert
  const [draft, setDraft] = useState(String(value));
  const commit = () => {
    const typed = Number(draft);
    // settings.rs clamps too; doing it here shows the corrected number at once
    const next = draft === '' ? value : Math.min(100, Math.max(1, Math.round(typed)));
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };
  return (
    <label className="field">
      {label}
      <span className="field-box">
        <input
          type="number"
          min={1}
          max={100}
          data-testid={testId}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
        />
        %
      </span>
    </label>
  );
}

function Toggle({
  title,
  hint,
  checked,
  onChange,
  last,
  testId,
}: {
  title: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  last?: boolean;
  testId?: string;
}) {
  return (
    <label className={`toggle${hint ? ' top' : ''}${last ? ' last' : ''}`}>
      <span className="toggle-text">
        <span>{title}</span>
        {hint ? <small>{hint}</small> : null}
      </span>
      <input
        type="checkbox"
        checked={checked}
        data-testid={testId}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

export function SettingsPanel({
  settings,
  onPatch,
  onDone,
}: {
  settings: Settings;
  onPatch: (patch: Partial<Settings>) => void;
  onDone: () => void;
}) {
  const [dataDir, setDataDir] = useState('');
  useEffect(() => {
    void getDataDir().then(setDataDir);
  }, []);
  return (
    <>
      <header className="sheet-head settings-head">
        <h1 className="settings-title">settings</h1>
        <button type="button" className="done-btn" data-testid="settings-done" onClick={onDone}>
          done
        </button>
      </header>
      <div className="sheet-body" data-testid="settings-panel">
        <div className="settings-body">
          <section className="settings-group">
            <h2 className="label">alerts</h2>
            <div className="thresholds">
              <NumberField
                label="turn amber at"
                value={settings.warnThreshold}
                testId="warn-input"
                onCommit={(n) => onPatch({ warnThreshold: n })}
              />
              <NumberField
                label="turn red at"
                value={settings.critThreshold}
                testId="crit-input"
                onCommit={(n) => onPatch({ critThreshold: n })}
              />
            </div>
            <Toggle
              title="notify me"
              hint={
                // notify_alerts.rs: no separate red alert once the red threshold is 95 or more
                settings.critThreshold >= 95
                  ? 'at 95% and when a window resets'
                  : 'when a window turns red, again at 95%, and when it resets'
              }
              checked={settings.notificationsEnabled}
              onChange={(v) => onPatch({ notificationsEnabled: v })}
              testId="notify-toggle"
            />
          </section>
          <section className="settings-group">
            <h2 className="label">look</h2>
            <Segmented
              label="Theme"
              options={[
                ['system', 'system'],
                ['dark', 'dark'],
                ['light', 'light'],
              ]}
              value={settings.theme}
              onPick={(theme) => onPatch({ theme })}
            />
            <Toggle
              title="floating pill"
              checked={settings.showPill}
              onChange={(v) => onPatch({ showPill: v })}
              testId="pill-toggle"
            />
            <Toggle
              title="start at login"
              checked={settings.launchAtLogin}
              onChange={(v) => onPatch({ launchAtLogin: v })}
            />
          </section>
          <section className="settings-group">
            <h2 className="label">value</h2>
            <Toggle
              title="count gateway sessions"
              hint="off: their tokens still show, but they don't add to the $ figure"
              checked={settings.includeGatewayInCost}
              onChange={(v) => onPatch({ includeGatewayInCost: v })}
              last
            />
          </section>
        </div>
      </div>
      <footer className="sheet-foot settings-foot">
        <span>tokentally {version}</span>
        {dataDir ? (
          <span className="data-dir" data-testid="data-dir" title={dataDir}>
            data in {dataDir}
          </span>
        ) : null}
      </footer>
    </>
  );
}

export function SheetHeader({
  snapshot,
  nowMs,
  onPill,
  onSettings,
}: {
  snapshot: WidgetSnapshot;
  nowMs: number;
  onPill: () => void;
  onSettings: () => void;
}) {
  const at = snapshot.readingUpdatedAt;
  const stale = snapshot.stale || (at ? nowMs - new Date(at).getTime() >= 15 * 60_000 : false);
  const age = formatAge(at ?? undefined, nowMs);
  const chip = !at ? 'no reading yet' : stale ? `stale · ${age}` : `synced ${age}`;
  return (
    <header className="sheet-head">
      <div className="brand">
        <Mark size={24} />
        <h1 className="wordmark">tokentally</h1>
        <span className="chip" data-stale={stale} data-testid="reading-age">
          {chip}
        </span>
      </div>
      <div className="icon-btns">
        <button type="button" className="icon-btn" aria-label="Show floating pill" onClick={onPill}>
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <rect x="3" y="8" width="18" height="8" rx="4" />
            <line x1="8" y1="12" x2="12" y2="12" />
          </svg>
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Settings"
          data-testid="settings-btn"
          onClick={onSettings}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <line x1="4" y1="7" x2="20" y2="7" />
            <line x1="4" y1="17" x2="20" y2="17" />
            <circle cx="9" cy="7" r="2.4" fill="var(--bg)" />
            <circle cx="15" cy="17" r="2.4" fill="var(--bg)" />
          </svg>
        </button>
      </div>
    </header>
  );
}
