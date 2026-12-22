# TokenTally spike report

Generated from a read-only scan of `%USERPROFILE%\.claude\projects\**\*.jsonl`.
Prints only keys, numbers, model ids and timestamps — no prompt or code text.

## Source: status line

Field | Present | Type | Redacted sample | Notes
--- | --- | --- | --- | ---
`session_id` | fixture | string | `fixture-session-0001` | From Appendix A fixture; not yet captured live
`transcript_path` | fixture | string | `~/.claude/projects/...` | Windows path, forward slashes
`cwd` | fixture | string | repo path | Working directory at status line time
`model.id` | fixture | string | `claude-opus-5-5` | Anthropic model id
`model.display_name` | fixture | string | `Opus` | Human-readable name
`cost.total_cost_usd` | fixture | number | `0.01234` | USD, session total
`cost.total_duration_ms` | fixture | number | `45000` | ms
`cost.total_api_duration_ms` | fixture | number | `2300` | ms
`cost.total_lines_added` | fixture | number | `156` | lines
`cost.total_lines_removed` | fixture | number | `23` | lines
`context_window.total_input_tokens` | fixture | number | `15500` | tokens
`context_window.total_output_tokens` | fixture | number | `1200` | tokens
`context_window.used_percentage` | fixture | number | `8` | percent 0-100
`context_window.current_usage.*` | fixture | object | input/output/cache tokens | per-window usage snapshot
`rate_limits` | not present | object | `five_hour`, `seven_day` | Absent through FreeLLMAPI (gateway); only appears for claude.ai Pro/Max/Ultra
`rate_limits.five_hour.used_percentage` | fixture | number | `23.5` | percent
`rate_limits.five_hour.resets_at` | fixture | number | `1738425600` | Unix seconds
`rate_limits.seven_day.used_percentage` | fixture | number | `41.2` | percent
`rate_limits.seven_day.resets_at` | fixture | number | `1738857600` | Unix seconds

Claude Code version: `2.1.353` (above the 2.1.287 mod threshold and 2.1.323 band-row threshold).
`rate_limits` did **not** appear — expected through FreeLLMAPI; bars must show `5h -- wk --` instead of breaking.
A live status line from a subscription session was captured on 2026-12-22: `fixtures/statusline-live-redacted.json`.

## Source: transcripts

Metric | Value
--- | ---
Transcript files scanned | 152
Total size (bytes) | 571575268 (~571 MB)
Total lines scanned | 178756
Malformed lines skipped | 0
Distinct entry `type` values | agent-name, ai-title, api-request, api-request-blob, api-request-route, api-request-shape, assistant, atis-latch, attachment, call-started, continued-in, cost-state, custom-title, data-flow-incomplete, data-flow-records, derived-from, file-history-delta, file-history-snapshot, last-prompt, mode, permission-mode, pr-link, queue-operation, relocated, session-owner, system, tools-used, user
`message.usage` fields | cache_creation, cache_creation_input_tokens, cache_read_input_tokens, fallback_credit, inference_geo, input_tokens, iterations, output_tokens, output_tokens_details, server_tool_use, service_tier, speed
Distinct `message.model` values | <synthetic>, @cf/openai/gpt-oss-120b, @cf/openai/gpt-oss-20b, claude-haiku-5-5, claude-opus-5-5, claude-sonnet-5-5, gemini-3-flash-preview, gemini-3.1-flash-lite, gemini-flash-latest, gemini-flash-lite-latest, gpt-5.6-luna, kilo-auto/free, nemotron-3-nano-omni-30b-a3b-reasoning, nvidia/nemotron-3-ultra-550b-a55b, nvidia/nemotron-3-ultra-550b-a55b:free, openrouter/free, qwen3.8-27b, qwen3.8-flash
Gateway (non-Anthropic) models | <synthetic>, @cf/openai/gpt-oss-120b, @cf/openai/gpt-oss-20b, gemini-3-flash-preview, gemini-3.1-flash-lite, gemini-flash-latest, gemini-flash-lite-latest, gpt-5.6-luna, kilo-auto/free, nemotron-3-nano-omni-30b-a3b-reasoning, nvidia/nemotron-3-ultra-550b-a55b, nvidia/nemotron-3-ultra-550b-a55b:free, openrouter/free, qwen3.8-27b, qwen3.8-flash
`message.id` + `requestId` duplicate count | 0

Anthropic models in transcripts: claude-haiku-5-5, claude-opus-5-5, claude-sonnet-5-5.
Gateway sessions are tagged `gateway: true`; their tokens count but are excluded from API-equivalent cost unless `--include-gateway`.

## Source: mod types

Item | Status | Exact name | Notes
--- | --- | --- | ---
`turn.step` | **verified** | `TurnStepInput` (input), `TurnStepResult` (output), `TurnStepChunk` (streaming) | Input: `e.agentId` marks subagents. Output: `result.usage` has input/output/cache tokens + `model`. Streaming chunks: `TurnStepTextChunk`, `TurnStepThinkingChunk`, `TurnStepToolChunk`, `TurnStepInputChunk`, `TurnStepStopChunk`, `TurnStepEngineChunk`
`turn.complete` | **verified** | `TurnCompleteInput`, `TurnCompleteResult`, `TurnCompleteReason`, `TurnRefusal` | Input: `e.durationMs`, `e.usage` (`TurnUsage`), `e.reason` ('answer' \| 'aborted' \| 'refusal' \| 'error'). Output: `{ text, usage?, by? }`. `TurnUsage` extends `ModelUsage` with `ephemeral_5m_input_tokens?`, `ephemeral_1h_input_tokens?`, `model: string`
`AbovePrompt` render site | **verified** | `AbovePromptRow` | One row per mod on 2.1.323+; component key `'AbovePrompt'`; fit to `e.props.bodyColumns`
`$.clock` | **corrected** | `$.clock.now()`, `$.clock.sleep(ms)`, `$.clock.every(ms, fn)` | `now()` returns `Promise<number>` (epoch ms, must be awaited); `sleep` returns `Promise<void>`; `every` returns a `Timer` object, stopped with `.cancel()`
`$.store` | **verified** | `EngineInterface.store` | `get(key)`, `set(key, value)`, `delete(key)`, `keys()` — persists across sessions
`$.ui.invalidate('ui.render')` | **corrected** | `$.ui.invalidate(event, loop?)` | Triggers re-render of `ui.render` hooks; returns `void` (no `.catch`)
`$.ui.toast` | **corrected** | `$.ui.toast(text, options?)` | Shows toast notification; returns `void` (no `.catch`)
File API | **corrected** | `$.fs.read`, `write`, `remove`, `rename`, `copy`, `list`, `exists`, `stat`, `ancestors` | No `mkdir` and no append: `write` creates parent folders as needed; a read or write over 4 MiB rejects; relative paths resolve under the session's working directory, absolute paths are used as given
Commands | **corrected** | `$.command.register({ name, description })` in `session.start` | Returns `Promise<{ command, dispose }>`; a plugin skill with the same bare name can take the slash command, so the skill is named `usage-summary`; `command.run` reads `e.args`; returns `{ text }`

Type declarations verified against `claude-code.d.ts` from the Claude Code 2.1.353 `plugin-authoring` skill.

> Correction (2026-12-21): the rows marked **corrected** were originally marked verified but did not match the engine types. They caused the band to crash at load and have since been fixed. JSX in mods compiles against the globals `h` and `Fragment`, not `React`.

## Open questions / plan changes

- `rate_limits` absent through FreeLLMAPI: expected; no plan change, bars show `5h --  wk --`. A live capture is in `fixtures/statusline-live-redacted.json`.
- `<synthetic>` is an internal Claude Code placeholder model, not a third-party gateway model; categorized separately as `modelKind: "synthetic"`.
- Deduplication uses `message.id` + top-level `requestId` (an earlier script checked `message.requestId` by mistake).
