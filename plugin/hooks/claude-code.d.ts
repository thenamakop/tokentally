// The subset of the Claude Code mod API this plugin uses, copied from the engine-laid
// `claude-code` types (Claude Code 2.1.353). When the engine loads the mod it writes the full
// file to `.claude-plugin/types/` (git-ignored); this committed subset keeps CI type-checking.
//
// A hooks module has no React: JSX compiles to the globals `h` and `Fragment`
// (classic runtime; tsconfig `"jsxFactory": "h", "jsxFragmentFactory": "Fragment"`).

type RenderNode = unknown;

declare const h: (
  tag: string | ((props: never) => RenderNode | null | undefined),
  props: Record<string, unknown> | null | undefined,
  ...children: unknown[]
) => RenderNode | null | undefined;

declare const Fragment: (props: { children?: RenderNode[] }) => RenderNode;

declare namespace JSX {
  interface IntrinsicElements {
    [elemName: string]: Record<string, unknown>;
  }
}

declare module 'claude-code' {
  /** `$.clock.every` / `$.clock.after` answer a Timer; `cancel()` stops it. */
  export type Timer = { cancel: () => void };

  export interface ModApi {
    command: {
      register(command: { name: string; description: string }): Promise<unknown>;
    };
    env: {
      get(name: string): Promise<string | undefined>;
    };
    fs: {
      /** Rejects when missing, or when the answer would be over 4 MiB. */
      read(path: string): Promise<string>;
      /** Writes a file, creating it and its directories as needed. */
      write(path: string, data: string): Promise<void>;
      exists(path: string): Promise<boolean>;
    };
    clock: {
      /** Resolves milliseconds since the epoch. */
      now(): Promise<number>;
      sleep(ms: number): Promise<void>;
      /** Calls `fn` every `ms` milliseconds until `cancel()`. */
      every(ms: number, fn: () => void): Timer;
    };
    store: {
      get(key: string): Promise<unknown>;
      set(key: string, value: unknown): Promise<void>;
      keys(): Promise<string[]>;
    };
    session: {
      /** Returns the session's id (the transcript file's name). */
      id(): Promise<string>;
    };
    ui: {
      resolve(e: unknown): Record<string, unknown>;
      /** Re-runs `ui.render` for this plugin's instances. Returns nothing. */
      invalidate(event: 'ui.render'): void;
      /** Returns nothing. */
      toast(text: string | undefined): void;
    };
  }

  export type Register = (
    on: (event: string, matcherOrHandler: unknown, maybeHandler?: unknown) => void,
    options?: Record<string, unknown>
  ) => void;
}
