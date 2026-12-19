---
name: token-analytics
description: >-
  Local offline Token Analytics, prompt cache telemetry, hourly activity rhythm,
  and reference API cost estimation for Antigravity App and CLI. Use when the
  user asks about token usage, quota pressure, API cost estimates, cache hit
  rate, heavy sessions/projects/models, or wants to open the analytics dashboard.
---

# Token Analytics

All metrics are computed strictly locally and read-only from Antigravity SQLite conversation trajectories (`~/.gemini/antigravity/conversations/*.db` and `~/.gemini/antigravity-cli/conversations/*.db`); usage data is never uploaded. Only the optional update checker queries GitHub Releases (`api.github.com/repos/pumblus/agy-token-analytics/releases/latest`) every 12 hours when enabled.

## Tool Routing

- **Interactive Dashboard (App UI)** -> call `open_usage` (returns a compact summary plus mounts the interactive MCP App in the global view or `aux_pane`).
- **Text / Tabular Analysis (App & CLI)** -> call `usage_report` with the matching `view`:
  - `overview`: KPIs, cache savings, top models & projects, 14-day spark summary.
  - `models`: breakdown by model or quota pool (`Gemini`, `Argon`, `Claude & GPT`) with cache hit rate and API cost estimate.
  - `projects`: workspace/project totals (case-merged, `/tmp` folded).
  - `sessions`: heaviest root conversations with subagent & `/btw` rollups.
  - `daily`: daily token, call, cache hit, and cost trend.
  - `scenarios`: tools, subagents, planning/orchestrator, memory/compaction, direct chat, CLI/internal.
  - `low_cache`: sessions with `<80%` cache hit rate and significant uncached input (`>=200k` tokens).
  - `hourly`: 24-hour circadian activity distribution.

## Common Parameters

- `days`: `1`, `7`, `30`, `90`, or `365` (all). Default `30`.
- `scope`: `all` | `app` | `cli`.
- `metric`: `weighted` (equiv. cost, default) | `cost` (est. public API USD) | `total` | `billable` (net new) | `calls`.
- `project` / `model`: optional case-insensitive substring filter.
- `limit`: row cap (default `15`).

## Standalone Terminal CLI & Browser UI

Users outside the chat loop can run:

```bash
agy-token-analytics                    # ANSI overview in terminal
agy-token-analytics --models --days=7  # model breakdown
agy-token-analytics --low-cache        # cache-miss audit
agy-token-analytics --tui              # live interactive terminal dashboard (auto narrow/wide)
agy-token-analytics --statusline       # ultra-fast (<3ms) status bar for AGY CLI settings.json
agy-token-analytics --print-statusline-cmd  # print ready-to-paste /statusline setup
agy-token-analytics --serve            # full interactive web UI on 127.0.0.1
```
