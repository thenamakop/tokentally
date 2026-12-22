/**
 * Runs the BUILT hooks module (hooks/register.js, what Claude Code loads) against a fake `$`
 * shaped like the documented mod runtime (engine-laid claude-code types, Claude Code 2.1.353):
 * - JSX compiles to the globals `h` / `Fragment`; there is no `React`
 * - `$.ui.invalidate` and `$.ui.toast` return void, not a Promise
 * - `$.clock.now()` resolves a number; `$.clock.every()` returns a Timer `{ cancel }`
 * - `$.fs` has no `mkdir` (`fs.write` creates directories); `$.session.id()` resolves the id
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

type Handler = (...args: unknown[]) => unknown;
interface Hook {
  readonly event: string;
  readonly matcher: unknown;
  readonly fn: Handler;
}
interface Node {
  readonly tag: unknown;
  readonly props: Record<string, unknown> | null | undefined;
  readonly children: unknown[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
const builtPath = path.join(here, 'register.js');
const NOW_MS = Date.UTC(2026, 11, 21, 12, 0, 0);
const NOW_SEC = Math.floor(NOW_MS / 1000);

function makeRuntime() {
  const files = new Map<string, string>();
  // exists on disk but every read rejects (as a read over 4 MiB does)
  const unreadable = new Set<string>();
  const writes: { path: string; data: string }[] = [];
  const toasts: string[] = [];
  const store = new Map<string, unknown>();
  const timers: { cancelled: boolean }[] = [];
  const session = { id: 'sess-a' };
  const commands: { name: string; description: string }[] = [];
  const registration: { error: Error | null } = { error: null };

  files.set(
    '/tt/live.json',
    JSON.stringify({
      schemaVersion: 1,
      updatedAt: new Date(NOW_MS).toISOString(),
      rate_limits: {
        five_hour: { used_percentage: 85, resets_at: NOW_SEC + 3600 },
        seven_day: { used_percentage: 34, resets_at: NOW_SEC + 86_400 },
      },
    })
  );

  const $ = {
    store: {
      get: async (key: string) => store.get(key),
      set: async (key: string, value: unknown) => {
        store.set(key, value);
      },
    },
    command: {
      // documented: register(spec) => Promise<{ command, dispose }>; may reject
      register: async (spec: { name: string; description: string }) => {
        commands.push(spec);
        if (registration.error) throw registration.error;
        return { command: spec.name, dispose: async () => undefined };
      },
    },
    env: { get: async (name: string) => (name === 'TOKENTALLY_DATA_DIR' ? '/tt' : undefined) },
    fs: {
      read: async (p: string) => {
        if (unreadable.has(p)) throw new Error(`read rejected: ${p}`);
        const v = files.get(p);
        if (v === undefined) throw new Error(`ENOENT: ${p}`);
        return v;
      },
      write: async (p: string, data: string) => {
        files.set(p, data);
        writes.push({ path: p, data });
      },
      exists: async (p: string) => files.has(p) || unreadable.has(p),
    },
    clock: {
      now: async () => NOW_MS,
      every: (_ms: number, _fn: () => void) => {
        const t = { cancelled: false };
        timers.push(t);
        return {
          cancel: () => {
            t.cancelled = true;
          },
        };
      },
    },
    ui: {
      invalidate: (_event: string) => undefined,
      toast: (text: string) => {
        toasts.push(text);
        return undefined;
      },
      resolve: (_e: unknown) => ({ Box: 'Box', Text: 'Text' }),
    },
    session: { id: async () => session.id },
  };
  return { $, files, unreadable, writes, toasts, timers, session, commands, registration, store };
}

async function loadHooks(): Promise<Hook[]> {
  const mod = (await import(`${pathToFileURL(builtPath).href}?t=${Date.now()}`)) as {
    register: (on: (event: string, a: unknown, b?: unknown) => void) => void;
  };
  const hooks: Hook[] = [];
  mod.register((event, a, b) => {
    hooks.push(
      typeof a === 'function'
        ? { event, matcher: undefined, fn: a as Handler }
        : { event, matcher: a, fn: b as Handler }
    );
  });
  return hooks;
}

function hook(hooks: Hook[], event: string): Handler {
  const h = hooks.find((x) => x.event === event);
  if (!h) throw new Error(`no ${event} hook registered`);
  return h.fn;
}

function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return (node as Node).children.map(textOf).join('');
}

async function runTurn(hooks: Hook[], $: unknown, durationMs: number) {
  const usage = {
    input_tokens: 1200,
    output_tokens: 300,
    cache_read_input_tokens: 5000,
    cache_creation_input_tokens: 800,
    model: 'claude-opus-5-5',
  };
  const step = hook(hooks, 'turn.step');
  const gen = step(
    $,
    { turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 2 },
    // biome-ignore lint/correctness/useYield: the engine's next() here streams no chunks, only the result
    async function* () {
      return { turnId: 't', index: 0, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage };
    }
  ) as AsyncGenerator<unknown, unknown>;
  let r = await gen.next();
  while (!r.done) r = await gen.next();
  await hook(hooks, 'turn.complete')(
    $,
    { answer: 'ok', durationMs, isAborted: false, turnId: 't', reason: 'answer', usage },
    async (e: unknown) => e
  );
}

async function report(hooks: Hook[], $: unknown): Promise<string> {
  const out = (await hook(hooks, 'command.run')(
    $,
    { command: 'tally', args: '' },
    async (e: unknown) => e
  )) as {
    text: string;
  };
  return out.text;
}

describe('built mod (hooks/register.js) against the documented runtime', () => {
  beforeAll(() => {
    // The mod runtime provides these globals; JSX in the bundle must call them.
    const g = globalThis as Record<string, unknown>;
    g.h = (tag: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Node => ({
      tag,
      props,
      children: children.flat(),
    });
    g.Fragment = (props: { children?: unknown[] }) => ({
      tag: 'Fragment',
      props,
      children: props.children ?? [],
    });
  });

  it('bundle has no React reference, no claude-code import and no .catch on void calls', () => {
    const src = readFileSync(builtPath, 'utf8');
    expect(src).not.toMatch(/React\./);
    expect(src).not.toMatch(/from\s+["']claude-code["']/);
    expect(src).not.toMatch(/\.(invalidate|toast)\([^)]*\)\s*\.catch/);
  });

  it('runs session.start (twice, as a reload), turn.step, turn.complete, command.run and ui.render without throwing', async () => {
    const rt = makeRuntime();
    const hooks = await loadHooks();
    const next = async (e: unknown) => e;

    await hook(hooks, 'session.start')(
      rt.$,
      { cwd: '/work/demo', surface: 'terminal', isInteractive: true },
      next
    );
    await hook(hooks, 'session.start')(
      rt.$,
      { cwd: '/work/demo', surface: 'terminal', isInteractive: true },
      next
    );
    expect(rt.timers).toHaveLength(2);
    expect(rt.timers[0]?.cancelled).toBe(true);
    expect(rt.toasts.length).toBeGreaterThan(0);

    await runTurn(hooks, rt.$, 4200);
    const turnWrites = rt.writes.filter((w) => w.path.endsWith('turns.jsonl'));
    expect(turnWrites).toHaveLength(1);
    const line = JSON.parse(turnWrites[0]?.data.trim().split('\n').at(-1) ?? '{}');
    expect(line.durationMs).toBe(4200);
    expect(line.session_id).toBe('sess-a');

    const mode = (await hook(hooks, 'command.run')(
      rt.$,
      { command: 'tally', args: 'band detail' },
      next
    )) as {
      text: string;
    };
    expect(mode.text).toContain('detail');

    const tree = await hook(hooks, 'ui.render')(
      rt.$,
      {
        component: 'AbovePrompt',
        surface: 'terminal',
        props: {
          bodyColumns: 120,
          hasSurvey: false,
          isCollapsed: false,
          isWorking: false,
          maxRows: 4,
        },
      },
      next
    );
    expect(tree).toMatchObject({ tag: 'Box' });
    expect(textOf(tree)).toMatch(/5h/);
  });

  it('starts fresh counters and writes under the new id when the session id changes (/clear)', async () => {
    const rt = makeRuntime();
    const hooks = await loadHooks();
    await hook(hooks, 'session.start')(
      rt.$,
      { cwd: '/work/demo', surface: 'terminal', isInteractive: true },
      async (e: unknown) => e
    );

    await runTurn(hooks, rt.$, 1000);
    await runTurn(hooks, rt.$, 2000);
    expect(await report(hooks, rt.$)).toContain('Turns: 2');

    // turn.complete alone must notice the new id (it is what writes turns.jsonl).
    rt.session.id = 'sess-b';
    await hook(hooks, 'turn.complete')(
      rt.$,
      { answer: 'ok', durationMs: 3000, isAborted: false, turnId: 't', reason: 'answer' },
      async (e: unknown) => e
    );

    const lines = (rt.files.get('/tt/turns.jsonl') ?? '')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.session_id)).toEqual(['sess-a', 'sess-a', 'sess-b']);
    const after = await report(hooks, rt.$);
    expect(after).toContain('Turns: 1');
    expect(after).toContain('Agent time: 3s');
    expect(after).toContain('Main tokens: 0 ');
  });

  it('registers the /tally mod command at session.start', async () => {
    const rt = makeRuntime();
    const hooks = await loadHooks();
    await hook(hooks, 'session.start')(rt.$, { cwd: '/work/demo' }, async (e: unknown) => e);
    expect(rt.commands.map((c) => c.name)).toEqual(['tally']);
    expect(hooks.find((x) => x.event === 'command.run')?.matcher).toEqual({ command: 'tally' });
  });

  it('shows exactly one toast, with the error message, when registration is rejected', async () => {
    const rt = makeRuntime();
    rt.files.delete('/tt/live.json'); // no limits, so no threshold toasts
    rt.registration.error = new Error('name already taken');
    const hooks = await loadHooks();
    await hook(hooks, 'session.start')(rt.$, { cwd: '/work/demo' }, async (e: unknown) => e);
    expect(rt.toasts).toHaveLength(1);
    expect(rt.toasts[0]).toContain('/tally');
    expect(rt.toasts[0]).toContain('name already taken');
    expect(rt.timers).toHaveLength(1); // session.start went on after the failure
  });

  it('band detail, compact and off change the band and confirm', async () => {
    const rt = makeRuntime();
    const hooks = await loadHooks();
    const passThrough = { passedThrough: true };
    const next = async () => passThrough;
    await hook(hooks, 'session.start')(rt.$, { cwd: '/work/demo' }, next);
    const run = async (args: string) =>
      (
        (await hook(hooks, 'command.run')(rt.$, { command: 'tally', args }, next)) as {
          text: string;
        }
      ).text;
    const render = () =>
      hook(hooks, 'ui.render')(
        rt.$,
        { component: 'AbovePrompt', props: { bodyColumns: 120, maxRows: 4 } },
        next
      ) as Promise<Node | typeof passThrough>;

    expect(await run('band detail')).toBe('TokenTally band mode set to detail.');
    expect(rt.store.get('tokentally.bandMode')).toBe('detail');
    expect(((await render()) as Node).children).toHaveLength(2);

    expect(await run('band compact')).toBe('TokenTally band mode set to compact.');
    expect(rt.store.get('tokentally.bandMode')).toBe('compact');
    expect(((await render()) as Node).children).toHaveLength(1);

    expect(await run('band off')).toBe('TokenTally band mode set to off.');
    expect(rt.store.get('tokentally.bandMode')).toBe('off');
    expect(await render()).toBe(passThrough);
  });

  it('never rewrites turns.jsonl when an existing file cannot be read', async () => {
    const rt = makeRuntime();
    const hooks = await loadHooks();
    rt.unreadable.add('/tt/turns.jsonl');
    await runTurn(hooks, rt.$, 1500);
    expect(rt.writes.filter((w) => w.path.endsWith('turns.jsonl'))).toHaveLength(0);
  });
});
