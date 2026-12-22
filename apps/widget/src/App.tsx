import { useEffect, useRef, useState } from 'react';
import {
  getSettings,
  getSnapshot,
  hidePopover,
  onSettingsUpdated,
  onSnapshotUpdated,
  refreshNow,
  showPopover,
  togglePill,
  updateSettings,
} from './api';
import {
  LimitRow,
  Pill,
  ProjectList,
  type Range,
  RangeSwitch,
  Receipt,
  SettingsPanel,
  SheetHeader,
} from './parts';
import type { Settings, WidgetSnapshot } from './types';
import './index.css';

export default function App() {
  const [snapshot, setSnapshot] = useState<WidgetSnapshot | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [view, setView] = useState<'popover' | 'pill'>('popover');
  const [showSettings, setShowSettings] = useState(false);
  const [range, setRange] = useState<Range>('today');
  const [nowMs, setNowMs] = useState(Date.now());
  const pointerDownPos = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('view') === 'pill') setView('pill');

    const unlisten: (() => void)[] = [];
    const init = async () => {
      const [snap, cfg] = await Promise.all([getSnapshot(), getSettings()]);
      setSnapshot(snap);
      setSettings(cfg);
      unlisten.push(await onSnapshotUpdated((updated) => setSnapshot(updated)));
      unlisten.push(await onSettingsUpdated((updated) => setSettings(updated)));
    };
    void init();

    const ticker = setInterval(() => setNowMs(Date.now()), 30_000);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void hidePopover();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(ticker);
      window.removeEventListener('keydown', onKey);
      for (const off of unlisten) off();
    };
  }, []);

  if (!snapshot || !settings) return null;

  const nowSec = Math.floor(nowMs / 1000);

  const patchSettings = async (patch: Partial<Settings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    await updateSettings(next);
  };

  if (view === 'pill') {
    return (
      <div
        data-theme={settings.theme}
        data-testid="pill-root"
        className="pill-wrap"
        data-tauri-drag-region
        onPointerDown={(e) => {
          pointerDownPos.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={(e) => {
          const down = pointerDownPos.current;
          pointerDownPos.current = null;
          if (!down) return;
          const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
          if (dist < 5) void showPopover();
        }}
      >
        <Pill snapshot={snapshot} settings={settings} nowSec={nowSec} />
      </div>
    );
  }

  const gw = snapshot.gatewaySessions;

  return (
    <div data-theme={settings.theme} data-testid="popover-root" className="sheet">
      {showSettings ? (
        <SettingsPanel
          settings={settings}
          onPatch={(p) => void patchSettings(p)}
          onDone={() => setShowSettings(false)}
        />
      ) : (
        <>
          <SheetHeader
            snapshot={snapshot}
            nowMs={nowMs}
            onPill={() => void togglePill()}
            onSettings={() => setShowSettings(true)}
          />
          <main className="sheet-body">
            {snapshot.error ? <div className="error-line">{snapshot.error}</div> : null}
            <section className="limits" aria-label="Plan limits">
              <LimitRow
                label="5h window"
                percentage={snapshot.sessionPercentage}
                resetsAt={snapshot.sessionResetsAt}
                nowSec={nowSec}
                warn={settings.warnThreshold}
                crit={settings.critThreshold}
                testId="limit-5h"
              />
              <LimitRow
                label="7 day window"
                percentage={snapshot.weekPercentage}
                resetsAt={snapshot.weekResetsAt}
                nowSec={nowSec}
                warn={settings.warnThreshold}
                crit={settings.critThreshold}
                testId="limit-wk"
              />
            </section>
            <RangeSwitch value={range} onPick={setRange} />
            <Receipt
              range={range}
              totals={range === 'today' ? snapshot.today : snapshot.thisWeek}
              nowMs={nowMs}
            />
            <ProjectList projects={snapshot.topProjects} />
          </main>
          <footer className="sheet-foot">
            {/* gatewaySessions counts every transcript on disk, any date (transcripts.rs:661-662) */}
            <span data-testid="gateway-count" title="counted across all transcripts">
              {gw} gateway {gw === 1 ? 'session' : 'sessions'} ·{' '}
              {settings.includeGatewayInCost ? 'in value' : 'not in value'}
            </span>
            <button
              type="button"
              className="text-btn"
              onClick={() => void refreshNow().then((s) => setSnapshot(s))}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M20 11a8 8 0 1 0-2.3 5.7" />
                <polyline points="20 4 20 11 13 11" />
              </svg>
              refresh
            </button>
          </footer>
        </>
      )}
    </div>
  );
}
