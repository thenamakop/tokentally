---
name: usage-summary
description: Summarize Claude Code token usage, API-equivalent value, gateway sessions, and agent time using the local `tally` CLI.
---

# TokenTally Usage Summary

When the user asks for their Claude Code usage, cost, tokens, rate limits, or session summary:

1. Run `tally today --json` (and optionally `tally week --json` or `tally doctor --json` if the user asks for weekly stats or troubleshooting).
2. If the `tally` binary is not installed, tell the user to install it with `npm i -g @thenamakop/tokentally` and stop.
3. Present a concise summary covering:
   - Tokens: input, output, cache creation, cache read, and total.
   - **API-equivalent value** (always use this phrase, never "spend" or "bill"): note that Pro, Max, and Ultra plans pay a flat fee.
   - **Gateway sessions**: note that gateway tokens are counted in totals while excluded from API-equivalent value unless `--include-gateway` is passed.
   - Agent time and its source (`turns` vs `api`).
   - Any warnings from `tally doctor` (missing `live.json`, unpriced models, malformed lines).
4. Never print or inspect transcript prompt or code content.
