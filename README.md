<div align="center">

<img src="plugin/.claude-plugin/icon.png" alt="TokenTally logo" width="84" height="84" />

# TokenTally

**Local-first usage tracker for Claude Code** — plan limits, tokens, API-equivalent value, and agent time across a status line, an above-prompt band, a `tally` CLI, and a Tauri 2 tray widget for Windows and Linux (beta).

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Version](https://img.shields.io/npm/v/%40thenamakop%2Ftokentally?label=version&color=green)
![Node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)
![Claude Code](https://img.shields.io/badge/Claude%20Code-%E2%89%A52.1.287-8A2BE2.svg)
![CLI and plugin platforms](https://img.shields.io/badge/CLI%20%26%20plugin-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)
![Widget](https://img.shields.io/badge/widget-Windows%2011%20%7C%20Linux%20beta-lightgrey.svg)
![Telemetry](https://img.shields.io/badge/telemetry-zero-success.svg)

</div>

<p align="center">
  <img src="docs/assets/band-and-statusline.svg" alt="TokenTally AbovePrompt band and status line output" width="840" />
</p>
<p align="center">
  <sub>Rendered from <code>fixtures/statusline-subscription.json</code> and <code>fixtures/statusline-gateway.json</code> (with fake clock before <code>resets_at</code>) alongside a coexisting Ponytail band.</sub>
</p>

<p align="center">
  <img src="docs/assets/hero-widget-dark.png" alt="TokenTally popover, dark theme: 5h and 7-day tally meters, today's token receipt with its API-equivalent value, top projects" width="320" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="docs/assets/hero-widget-light.png" alt="TokenTally popover, light theme: the same view in paper colours" width="320" />
</p>

---

## Why TokenTally?

Most Claude Code limit trackers scrape sign-in credentials on disk and call an undocumented endpoint. TokenTally takes the documented route:

- **Documented data first.** Plan limits come from Claude Code's status line `rate_limits` field; token history comes from read-only local JSONL transcripts. No credentials file is ever read.
- **One local store, four surfaces.** `~/.tokentally/` keeps `tally`, the status line, the `AbovePrompt` band, and the desktop widget aligned on the same numbers.
- **Usage beside limits.** Input, output, cache creation, cache read, API-equivalent value, and agent time sit right next to your 5-hour and 7-day bars.
- **Native shell, no Electron.** Built with Tauri 2 on Windows WebView2. The installers are about 2.9 MB (MSI) and 2.1 MB (NSIS). When idle with the pill off, the widget uses about 25 MB of working set after a fresh start and 42 MB once the popover has been opened and closed (13 MB and 17 MB of private memory). With the pill on, its process tree uses about 188 MB of private memory, or about 442 MB of working set, which counts pages shared between WebView2 processes more than once. Idle CPU measured 0%. See [docs/perf.md](docs/perf.md).

## How It Works

```mermaid
flowchart LR
  subgraph CC["Claude Code"]
    SL["statusLine stdin JSON (rate_limits, cost)"]
    MOD["Mod hooks (turn.step, turn.complete)"]
    TR["~/.claude/projects/**/*.jsonl (read-only)"]
  end

  subgraph Store["~/.tokentally/ (local store)"]
    LIVE["live.json"]
    TURNS["turns.jsonl"]
    IDX["index.json"]
  end

  SL -->|"tally statusline"| LIVE
  MOD -->|"append TurnRecord"| TURNS
  TR -->|"incremental byte-offset scan"| IDX

  LIVE --> BAND["AbovePrompt band"]
  LIVE --> WIDGET["Tauri 2 tray widget & pill"]
  TURNS --> CLI["tally CLI"]
  TURNS --> WIDGET
  IDX --> CLI
  IDX --> WIDGET
```

## Quick Install (Three Steps)

### 1. Install the CLI

```bash
npm i -g @thenamakop/tokentally
```

Requires Node.js 20+.

### 2. Wire the status line (limits sensor)

Add `statusLine` to `~/.claude/settings.json` (`%USERPROFILE%\.claude\settings.json` on Windows):

<details open>
<summary><strong>Windows (PowerShell / default)</strong></summary>

```json
{
  "statusLine": {
    "type": "command",
    "command": "tally statusline"
  }
}
```
</details>

<details>
<summary><strong>Windows (Git Bash / explicit node path)</strong></summary>

```json
{
  "statusLine": {
    "type": "command",
    "command": "node \"$(npm root -g)/@thenamakop/tokentally/dist/index.js\" statusline"
  }
}
```
</details>

<details>
<summary><strong>macOS / Linux</strong></summary>

```json
{
  "statusLine": {
    "type": "command",
    "command": "tally statusline"
  }
}
```
</details>

### 3. Install the Claude Code plugin (band + `/tally` command + usage-summary skill)

```text
/plugin marketplace add thenamakop/tokentally
/plugin install tokentally@tokentally-marketplace
```

Restart Claude Code after installing. For the desktop tray widget, download the installer for Windows (`.exe` or `.msi`, see the SmartScreen note below) or Linux (`.deb` or `.tar.gz`) from [GitHub Releases](https://github.com/thenamakop/tokentally/releases/latest), or build locally with `pnpm --filter widget tauri build`.

---

## Surfaces Tour

### Status Line (`tally statusline`)

Verified fixture outputs:

```text
# Subscription fixture (fixtures/statusline-subscription.json, --now 1738418400)
5h ▓▓░░░░░░ 23% ↺ 2h00m │ wk ▓▓▓░░░░░ 41% ↺ Thu 21:30 │ ctx 15.5k │ $0.01 │ agent 2s

# Gateway fixture (no rate_limits)
5h --  wk -- │ ctx 10k │ gateway │ agent 1s
```

- **Color thresholds**: green `< 50%`, amber `50–79%`, red `≥ 80%`. Respects `NO_COLOR` and `--no-color`.
- **Zero transcript reads**: reads only stdin JSON and merges `~/.tokentally/live.json` atomically.
- **Sticky valid limits**: keeps prior valid windows in `live.json` when a reading omits `rate_limits`; drops any window once `resets_at` passes.

### Above-Prompt Band & `/tally` Command

- **Modes**: `/tally band compact` (1 row: limits, session ↑/↓, value, agent time), `/tally band detail` (2 rows: adds cache tokens, turns, last-turn value, subagent tokens, stale reading age), or `/tally band off` (persisted via `$.store`).
- **Live updates**: tracks `turn.step` separately for main agent and subagents (`e.agentId`), sums `turn.complete` `durationMs`, polls `live.json` every 5 s, and redraws only when the rendered fingerprint changes.
- **Threshold toasts**: alerts once per window at 80% and again at 95%, re-arming automatically when `resets_at` changes.
- **Coexistence**: uses `AbovePrompt` stacking on Claude Code `2.1.323+` so other bands (such as Ponytail) remain on their own row.

### Legend

Each symbol means one thing on the status line and the band.

| Segment | Status line | Band | Meaning |
| --- | --- | --- | --- |
| `5h ▓▓░░ 23% ↺ 2h00m` | yes | yes | 5-hour limit used, and time until it resets (`--` when no reading yet, `↺ reset` once it has passed) |
| `wk ▓▓░░ 41% ↺ Thu 21:30` | yes | yes | Weekly limit used, and when it resets |
| `ctx 434k` | yes | no | Current context size: the latest request's input plus cache tokens (`context_window.total_input_tokens`). Not a session total |
| `↑54 ↓38.3k` | no | yes | This session's cumulative fresh input (↑) and output (↓) tokens, main agent plus subagents, cache tokens excluded |
| `$0.01` | yes | yes | API-equivalent value of the session (`gateway` for non-Anthropic models, which are excluded) |
| `agent 2s` | yes | yes | Agent time: API time from the payload on the status line, summed `turn.complete` durations on the band |
| `cache+ 5k cache↻ 2k` | no | detail | Session cache-write and cache-read tokens |
| `turns 2` | no | detail | Completed turns this session |
| `last $0.01` | no | detail | API-equivalent value of the last turn |
| `sub 12k` | no | detail | Subagent tokens (shown when non-zero) |
| `as of 7m ago` | no | detail | Age of the limits reading, once it is 5 minutes old |

**Turn log versus transcripts.** `turns.jsonl` counts completed turns; transcripts count every request. A turn's line is written at `turn.complete`, so during a turn `tally session` already includes that turn's requests while `turns.jsonl` doesn't yet. Once the session is idle the two agree field for field.

### `tally` CLI

| Command | Purpose |
| --- | --- |
| `tally today` | Local-day totals, per-model breakdown, API-equivalent value, agent time |
| `tally week` | Current ISO 8601 week (Mon–Sun) with daily breakdown |
| `tally session [<id>]` | Single session breakdown: the latest session, or the one matching an exact id or prefix |
| `tally projects [--top N]` | Top `N` projects ranked by tokens (default `5`) |
| `tally statusline [--fixture <file>]` | One-line status bar + atomic `live.json` sensor |
| `tally doctor` | Versions, paths, unreadable errors, `live.json` age, gateway/synthetic/unpriced models |

Global flags: `--json`, `--include-gateway`, `--transcripts <dir>`, `--data-dir <dir>`, `--prices <path>`, `--tz <iana-tz>`, `--rescan`, `--no-color`, `--version`, `--help`.

### Desktop Widget (Tauri 2)

<p align="center">
  <img src="docs/assets/widget-states.png" alt="TokenTally floating pill when calm, past warning and past critical, in dark and light themes" width="780" />
</p>

- **Tray icon**: the tally mark (three strokes and a slash), drawn at runtime; the slash turns amber or red when the higher of the two windows passes your thresholds. The tooltip has four lines: `tokentally`, `5h  49%  · resets in 3h08m`, `wk  46%  · resets mon 03:30`, `synced 12m ago`. Left-click toggles the popover; the right-click menu has `Open`, `Show pill`, `Refresh`, `Launch at login` and `Quit`.
- **Popover (`380×720`, shorter on small screens)**: a tally meter per window (four groups of five, 5% a tick) with the percentage and a live countdown; a `today` / `this week` switch over a receipt of in, out, cache write, cache read and total tokens, the `≈ $` API-equivalent value and agent time; top 5 projects across all transcripts on disk; gateway session count. The header and footer stay put and the middle scrolls. The popover is clamped inside the screen's work area.
- **Settings**: `alerts` (turn amber at, turn red at, notify me), `look` (system, dark or light theme; floating pill; start at login) and `value` (count gateway sessions).
- **Floating pill (up to `320×48`)**: frameless, transparent, draggable, always-on-top capsule with a 10-tick meter and percentage for `5h` and `wk`, and a remembered position.
- **Data loop**: watches `~/.tokentally/` with 500 ms debounce plus a 5 s mtime fallback poll on Windows, and rescans transcripts incrementally every 60 s.
- **Alerts**: native OS notifications when a window reaches your red threshold (default 80%), again at 95%, and when it resets. With the red threshold at 95% or more, only the 95% and reset alerts fire.

---

## Data-Source Table

| Metric | Source | Documented? | Caveat |
| --- | --- | --- | --- |
| 5-hour & 7-day bars | `statusLine` stdin `rate_limits` | Yes (Claude Code `2.1.80+`) | Pro/Max/Ultra only; shared with claude.ai/desktop/mobile; pauses while Claude Code is closed |
| Live session tokens | Mod `turn.step` | Yes (`2.1.287+`) | Subagent calls include `e.agentId` |
| Historical tokens | `~/.claude/projects/**/*.jsonl` | Stable, undocumented | Deduplicated by `message.id` + top-level `requestId`; malformed lines skipped and counted |
| Agent time | `~/.tokentally/turns.jsonl`, fallback API duration | Yes | Prefers summed `turn.complete` `durationMs` when present |
| API-equivalent value | Bundled `packages/core/prices.json` (USD / MTok) | Public list rates | Estimate only — see disclaimer below |

Storage uses plain local **JSON and JSONL files** in `~/.tokentally/` (`live.json`, `turns.jsonl`, `index.json`, `widget-settings.json`). No SQLite database or background daemon is used.

## API-Equivalent Value & Gateway Sessions

- **API-equivalent value** multiplies token counts (input, output, 5m/1h cache writes, cache reads, tiered thresholds) by published Anthropic per-million-token rates. Pro, Max, and Ultra subscribers pay a flat fee, so this is an estimate of equivalent API pricing — never your bill or spend.
- **Gateway sessions** (non-Anthropic model ids such as FreeLLMAPI or OmniRoute) are tagged `gateway: true`. Their tokens always count in usage totals, while their API-equivalent value is excluded unless you pass `--include-gateway` (or enable the widget toggle). `<synthetic>` placeholder entries are tracked separately as `synthetic`.

## Privacy & Security

Everything stays on your machine: zero telemetry, zero outbound network calls during normal operation, zero credential reads, and read-only transcript scanning that never stores or prints prompt or source text.

See [SECURITY.md](SECURITY.md) for the exact plugin capability disclosure taken verbatim from `claude plugin validate ./plugin`.

## Platform Notes & SmartScreen

- **Requirements**: Node.js `20+`, Claude Code `2.1.287+` for mods (`2.1.323+` for stacked band rows).
- **CLI, status line and plugin**: Windows, macOS and Linux. The automated tests run on all three; day-to-day use so far is on Windows 11.
- **Desktop widget**: Windows 11, plus a Linux beta. There is no macOS build yet.
- **Linux widget (beta, x86_64)**: needs glibc 2.39 or later (Ubuntu 24.04, Debian 13 or newer). Install the `.deb` with `sudo apt install ./TokenTally_*_amd64.deb`, or unpack the `.tar.gz` and see its `INSTALL.txt`. Linux trays report no left-click, so open the widget from the icon's menu with `Open`; there is no tooltip. GNOME needs the AppIndicator extension, which Ubuntu ships with. The widget runs through XWayland on Wayland.
- **Windows SmartScreen**: Unsigned installers trigger *"Windows protected your PC"*. Click **More info** → **Run anyway**.

## Known limits

- The widget total includes estimated values and treats unpriced models as $0. `tally doctor` lists both.
- The band in Claude Code prices every request at global, standard rates.

## Troubleshooting & FAQ

<details>
<summary><strong>Status line shows <code>5h --  wk --</code></strong></summary>
Expected on API-key or gateway sessions (e.g. FreeLLMAPI) because Claude Code only sends <code>rate_limits</code> to claude.ai Pro, Max, and Ultra sessions. Token counts and agent time still work.
</details>

<details>
<summary><strong>Widget shows a stale age after closing Claude Code</strong></summary>
By design. Because Claude Code only refreshes <code>rate_limits</code> during active sessions, the widget keeps the last reading and shows its age. Once <code>resets_at</code> passes, the bar switches to <code>0%</code> and <code>reset</code>.
</details>

<details>
<summary><strong><code>tally</code> reports no data</strong></summary>
Run <code>tally doctor</code> to inspect transcript directory readability, <code>live.json</code> age, <code>prices.json</code>, gateway models, unpriced models, and malformed line counts.
</details>

<details>
<summary><strong>How do I reset local cached data?</strong></summary>
Delete <code>~/.tokentally/index.json</code> (or run <code>tally today --rescan</code>). Deleting <code>live.json</code> never crashes the status line, mod, or widget.
</details>

<details>
<summary><strong>Band does not appear in SSH or WSL</strong></summary>
Claude Code mods run in-process in the terminal and Desktop Code tab only (not SSH/WSL sessions). The status line and CLI work everywhere.
</details>

## Development

```bash
pnpm install
pnpm lint
pnpm -r build       # before typecheck, which reads the built types
pnpm -r typecheck
pnpm --filter tokentally-core test
pnpm --filter ./packages/cli test
pnpm --filter tokentally-plugin test
pnpm --filter widget test:e2e
node plugin/build.js --check
node scripts/bump-version.mjs --check
claude plugin validate ./plugin
claude plugin validate .
pnpm --filter widget tauri build   # requires MSVC Build Tools on Windows
```

Repository layout: `packages/core` (pure browser + `./node` library, zero runtime deps), `packages/cli` (esbuild-bundled `tokentally` CLI), `plugin` (`AbovePrompt` mod, `/tally` command, `/tokentally:usage-summary` skill), `.claude-plugin/marketplace.json`, `apps/widget` (Tauri 2 + React + Vite).

## License

MIT © 2026 Maulik Gupta
