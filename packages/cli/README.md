# @thenamakop/tokentally

`tally` is the command-line tool for TokenTally, a local-first usage tracker for Claude Code. It reads your Claude Code transcripts on your machine and reports tokens, API-equivalent value, and agent time. It also renders a one-line status bar that records your 5-hour and 7-day rate limits. Nothing leaves your machine.

```bash
npm i -g @thenamakop/tokentally
```

Requires Node.js 20 or later.

## Commands

| Command | What it does |
| --- | --- |
| `tally today` | Today's usage and API-equivalent value |
| `tally week` | Current ISO week (Mon-Sun) breakdown |
| `tally session [<id>]` | Single session breakdown (default: the latest session) |
| `tally projects [--top N]` | Top N projects by tokens (default: 5) |
| `tally statusline [--fixture]` | Render one-line bar and save `live.json` |
| `tally doctor` | Paths, versions, limits age, gateway and pricing checks |

| Flag | What it does |
| --- | --- |
| `--json` | Machine-readable JSON output |
| `--include-gateway` | Include gateway sessions in API-equivalent value |
| `--transcripts <dir>` | Override Claude transcript directory |
| `--data-dir <dir>` | Override `~/.tokentally` data directory |
| `--prices <path>` | Override `prices.json` path |
| `--tz <iana-tz>` | Override timezone (default: system local) |
| `--rescan` | Ignore `index.json` and rescan from byte 0 |
| `--no-color` | Disable ANSI colors (also respects `NO_COLOR`) |
| `--version`, `-v` | Print version |
| `--help`, `-h` | Print help |

## Status line

Add this to `~/.claude/settings.json` (`%USERPROFILE%\.claude\settings.json` on Windows).

Windows:

```json
{
  "statusLine": {
    "type": "command",
    "command": "tally statusline"
  }
}
```

macOS / Linux:

```json
{
  "statusLine": {
    "type": "command",
    "command": "tally statusline"
  }
}
```

If your shell can't find `tally`, point `node` at the installed file instead: `node "$(npm root -g)/@thenamakop/tokentally/dist/index.js" statusline`.

## More

The full project, including the Claude Code plugin and the desktop tray widget, is at [github.com/thenamakop/tokentally](https://github.com/thenamakop/tokentally#readme).

The unscoped `tokentally` package on npm is an unrelated project. This tool is `@thenamakop/tokentally`.
