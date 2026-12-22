# TokenTally Claude Code Plugin

Local-first usage tracker plugin for Claude Code. Adds an `AbovePrompt` usage band, `/tally` command, threshold toasts at 80% and 95%, `turns.jsonl` duration logging, and the `usage-summary` skill.

## Install

```text
/plugin marketplace add thenamakop/tokentally
/plugin install tokentally@tokentally-marketplace
```

Also install the CLI limits sensor so `~/.tokentally/live.json` stays updated with `rate_limits`:

```bash
npm i -g @thenamakop/tokentally
```

## Features

- **`AbovePrompt` band**: 1-row `compact` (mirrors `tally statusline`) or 2-row `detail` (adds cache tokens, turns, last-turn value, subagent tokens, stale reading age), truncated cleanly to `bodyColumns`. Coexists with other bands on Claude Code 2.1.323+.
- **`/tally` command**: session summary and `/tally band compact|detail|off` (persisted via `$.store`).
- **Threshold toasts**: once per window at 80% and again at 95%; re-arms automatically after `resets_at`.
- **Turn logging**: appends one `TurnRecord` line per completed turn to `~/.tokentally/turns.jsonl`.
- **`usage-summary` skill** (`/tokentally:usage-summary`, or ask Claude for your usage): runs `tally today --json` and summarizes usage using API-equivalent value. It is separate from the `/tally` command, which the mod registers.
