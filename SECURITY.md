# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| 1.0.x | Yes |

## Reporting a Vulnerability

Please report vulnerabilities privately using **GitHub Security Advisories** on `https://github.com/thenamakop/tokentally/security/advisories/new`. Do not disclose security issues in public issues before a fix is available.

## What the Mod Can Access

Built directly from `pnpm plugin:validate` (`claude plugin validate ./plugin`, Claude Code 2.1.353; paths repo-relative):

```text
Validating hooks: plugin/hooks/hooks.json

  > ./register.js hooks: session.start, turn.step, turn.complete, ui.render{component=AbovePrompt} (default matcher key: plugin), command.run{command=tally}
  > ./register.js answers its own command: command.run{command=tally}
  > ./register.js calls: $.clock.every, $.clock.now (via nowOf), $.command.register, $.env.get (via dataDirOf), $.fs.exists, $.fs.read, $.fs.write, $.session.id (via sessionIdOf), $.store.get, $.store.set, $.ui.invalidate (via safeInvalidate), $.ui.resolve, $.ui.toast (via safeToast)
  > ./register.js spelled at $.command.register: tally
  > ./register.js env writes: nothing
  > ./register.js env reads: HOME, TOKENTALLY_DATA_DIR, USERPROFILE

Provides:

  > modules: hooks/register.js
  > skills: tokentally:usage-summary
```

### Plain-English Summary

- **Files read/written by the mod**: Reads `~/.tokentally/live.json` (limit readings from `tally statusline`) and creates/appends `~/.tokentally/turns.jsonl` (per-turn token counts, model id, gateway flag, duration). It does **not** read `~/.claude/projects/` transcripts directly.
- **Persistent mod state (`$.store`)**: Stores only `tokentally.bandMode` (`compact` | `detail` | `off`) and `tokentally.toastsFired` (last alerted `resets_at` timestamps and booleans).
- **Environment variables**: Reads only `HOME`, `USERPROFILE`, and optional `TOKENTALLY_DATA_DIR`. Writes nothing.
- **Network**: Zero outbound network calls in core, CLI, plugin, or widget.
- **Credentials**: Never reads `~/.claude/.credentials.json` or any OAuth/API keys.
- **Transcript privacy (`tally` CLI & widget)**: Read-only scans extract only keys, token counts, model ids, request ids, session ids, folder names, and timestamps — never prompt text or source code.

## Supply Chain

- Dependencies pinned in `pnpm-lock.yaml` and `apps/widget/src-tauri/Cargo.lock`.
- `tokentally` CLI publishes via GitHub Actions with `--provenance`.
- Desktop installers publish as draft releases with `SHA256SUMS.txt`.
