<div align="center">
  <img src="assets/logo.svg" width="64" height="64" alt="agy-token-analytics logo" />
  <h1>agy-token-analytics</h1>
  <p><strong>Ultra-fast, 100% offline Token Analytics, prompt cache telemetry &amp; API cost estimation for Google Antigravity App and CLI.</strong></p>
  <p>
    <a href="README.zh-CN.md">简体中文</a> ·
    <a href="#features">Features</a> ·
    <a href="#benchmarks">Benchmarks</a> ·
    <a href="#install">Install</a> ·
    <a href="#cli--tui">CLI &amp; TUI</a> ·
    <a href="#mcp-tools">MCP Tools</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-v0.2.1-cf623c" alt="v0.2.1" />
    <img src="https://img.shields.io/badge/node-%3E%3D22.13-1d754e" alt="Node >= 22.13" />
    <img src="https://img.shields.io/badge/runtime%20deps-0-316696" alt="Zero runtime deps" />
    <img src="https://img.shields.io/badge/network-local%20telemetry%20%2B%20opt--out%20update-181816" alt="Local telemetry with optional update check" />
    <img src="https://img.shields.io/badge/license-MIT-6a50ab" alt="MIT License" />
  </p>
</div>

---

<p align="center">
  <img src="assets/screenshots/dashboard-dark.png" width="100%" alt="Token Analytics Dashboard — Dark Theme" />
</p>

## Gallery

<p align="center">
  <img src="assets/screenshots/dashboard-light.png" width="100%" alt="Token Analytics Dashboard — Light Theme" />
</p>

<table>
  <tr>
    <td width="64%" valign="top">
      <img src="assets/screenshots/activity-heatmap.png" width="100%" alt="26-Week Contribution Heatmap and 24-Hour Circadian Rhythm" />
      <p align="center"><sub>26-Week Contribution Grid &amp; 24-Hour Circadian Rhythm</sub></p>
    </td>
    <td width="36%" rowspan="2" valign="top">
      <img src="assets/screenshots/aux-pane.png" width="100%" alt="Narrow aux_pane Responsive View" />
      <p align="center"><sub>Responsive <code>aux_pane</code> (420px)</sub></p>
    </td>
  </tr>
  <tr>
    <td width="64%" valign="top">
      <img src="assets/screenshots/session-drawer.png" width="100%" alt="Slide-Over Session Detail Drawer" />
      <p align="center"><sub>Slide-Over Session Detail Drawer (Model Mix, Subagents &amp; <code>/btw</code>)</sub></p>
    </td>
  </tr>
</table>

> *All screenshots above are rendered from synthetic demo SQLite fixtures via `node scripts/generate-screenshots.mjs`.*

## Features

- **Universal App + CLI Plugin**: Zero-runtime-dependency native Antigravity plugin (`plugin.json` + `mcp_config.json` + `skills/`). Works in Antigravity Desktop App (global page & `aux_pane`), IDE, and `agy` CLI (`usage_report`, `--statusline`, `--tui`, `--serve`).
- **Editorial Precision Telemetry UI**: Adaptive Light (warm stone / parchment) & Dark (obsidian graphite) dashboard inheriting host CSS variables:
  - Asymmetric Bento KPIs with **Est. API Cost**, **Prompt Cache Savings (`Saved $`)**, SVG **Cache Efficiency Arc Gauge**, and **14-day Sparkline**.
  - Edge-to-edge **Daily Telemetry** SVG chart with 7-day moving average, multi-date union filtering, **26-week Heatmap + 24-hour Rhythm**, and **Cache % Trend** with 80% threshold line.
  - **Models & Cost** / **Quota Pools** (`Gemini`, `Argon`, `Claude & GPT`) with tabular numeric alignment, collapsible Top 8 list, and **Scenario Donut** + efficiency highlights.
  - **Slide-Over Session Detail Drawer** (model breakdown, subagents, `/btw` forks, daily history, one-click ID copy) & **In-App Pricing Rates Drawer** (persists custom `$/1M` overrides to local `config.json`).
  - One-click **Export** (Markdown clipboard, CSV, JSON) and keyboard shortcuts (`/` search, `r` refresh, `Esc` close).
- **Accurate Domain Accounting**:
  - Reads both App (`~/.gemini/antigravity/conversations/*.db`) and CLI (`~/.gemini/antigravity-cli/conversations/*.db`) SQLite trajectories.
  - Deduplicates `/btw` side-question fork snapshots (`trajectory_type === 22`) and folds them under their parent session.
  - Bills `step_type === 23` compaction checkpoints and attributes `MEMORY.md` / `knowledge/` operations.
  - Normalizes Gemini 4 (`Neon`, `Carbon`, `Argon`, `Hydrogen`, `Helium`), `Orchestrator`, Claude 4.x/5.5, and GPT-OSS models.
- **Local Read-Only Telemetry + In-Place Updater**: Conversation SQLite analytics are 100% local, read-only (`immutable=1` URIs), and never uploaded. A lightweight background check (every 12h, toggleable in the **Updates** drawer) checks GitHub Releases for new versions and supports verified one-click in-place updates into your existing install directory/drive while preserving `${PLUGIN_DATA}`.

## Benchmarks

Measured against a real local dataset of **663 SQLite conversation databases (5.3 GB, 28,293 API calls, 4.21B cache-read tokens)** with **0-diff exact parity** on calls, tokens, and API cost estimates:

| Metric | Legacy JSON Engine | `agy-token-analytics` v0.1.0 | Improvement |
| :--- | ---: | ---: | ---: |
| **Cold full scan** | `5,591 ms` | **`283 ms`** | **19.8× faster** (`worker_threads` + `immutable=1`) |
| **Warm cold-process start** | `218 ms` | **`24.7 ms`** | **8.8× faster** (SQLite WAL cache) |
| **Warm watched query** | `184 ms` | **`0.07 ms`** | **2,634× faster** (`fs.watch` + memo) |
| **Disk cache size** | `8.69 MB` JSON | **`1.41 MB` SQLite WAL** | **6.2× smaller** |
| **MCP wire payload** | `765 KB` | **`153 KB` Wire v2** | **5.0× smaller** (`~200 B` on ETag hit) |
| **Bundled App HTML** | `750 KiB` | **`340 KiB`** | **2.2× smaller** |

## Install

Requires **Node.js >= 22.13.0** (uses built-in `node:sqlite`). All runtime bundles are pre-built in `dist/` — no `npm install` needed to use the plugin.

### Option 1: Antigravity Plugin (App + IDE + CLI)

```bash
agy plugin install https://github.com/pumblus/agy-token-analytics
```

Or clone directly into your global plugins folder:

```bash
git clone https://github.com/pumblus/agy-token-analytics.git ~/.gemini/config/plugins/agy-token-analytics
```

### Option 2: Verify Plugin Manifest

```bash
agy plugin validate ~/.gemini/config/plugins/agy-token-analytics --strict
```

## CLI & TUI

Run directly from the plugin directory (or `npm link` for global `agy-token-analytics` command):

```bash
# Pretty ANSI overview (KPIs, cache savings, 14d sparkline, top models/projects)
node ~/.gemini/config/plugins/agy-token-analytics/bin/cli.mjs

# Specific views & filters
node .../bin/cli.mjs --models --days=7
node .../bin/cli.mjs --projects --scope=cli
node .../bin/cli.mjs --low-cache
node .../bin/cli.mjs --hourly --json

# Live interactive TUI (auto-adapts to 36-46 col split panes & full-screen)
node .../bin/cli.mjs --tui

# Launch the full interactive web dashboard on http://127.0.0.1:4789
node .../bin/cli.mjs --serve

# Check for updates & update the current install directory in place
node .../bin/cli.mjs --check-update
node .../bin/cli.mjs --update
```

### Native `agy` CLI Status Line (`< 3ms` cached)

> Antigravity CLI does not currently expose a plugin widget slot inside the built-in Agent View sidebar. The official zero-hack way to embed live telemetry inside the `agy` TUI is a custom `statusLine` command with `"stack_with_default": true` — or run `--tui` in a narrow split pane beside Agent View.

Print the ready-to-paste config snippet:

```bash
node ~/.gemini/config/plugins/agy-token-analytics/bin/cli.mjs --print-statusline-cmd
```

Example `~/.gemini/antigravity-cli/settings.json`:

```json
{
  "statusLine": {
    "type": "command",
    "command": "node ~/.gemini/config/plugins/agy-token-analytics/bin/cli.mjs --statusline",
    "stack_with_default": true
  }
}
```

Output adapts cleanly to terminal width:

```text
◆ Token 30d 75.1M · API $158 · Saved $477 (89% cache) · Today 4.9M ($11) · ▁▃▅▂▇▄█
```

Pass `--lines=2` for an extra line showing your top model and live session cost.

## MCP Tools

| Tool | Visibility | Description |
| :--- | :--- | :--- |
| `open_usage` | Model + App Entrypoints (`global`, `aux_pane`) | Opens the interactive MCP App dashboard and returns a compact Markdown overview |
| `usage_report` | Model + CLI | Returns structured JSON + Markdown tables (`overview`, `models`, `projects`, `sessions`, `daily`, `scenarios`, `low_cache`, `hourly`) |
| `query_usage` | App-only | Returns the compact Wire v2 dataset (supports `ifNoneMatchRev` ETag fast path) |
| `save_pricing` | App-only | Saves custom `$/1M` API rate overrides to local `config.json` |
| `manage_update` | App-only | Checks GitHub Releases (12h ETag cache, toggleable), shows detected install path/drive, and applies SHA-256 verified in-place updates |

## Custom Pricing Config

Edit rates directly via the **Rates** drawer in the dashboard, or place `tokenPricing` in `~/.gemini/config/agy-token-analytics.json`:

```json
{
  "tokenPricing": {
    "gemini 4 neon": { "in": 3.0, "cache": 0.15, "out": 15.0 },
    "claude sonnet 5.5": { "in": 2.0, "cache": 0.1, "out": 10.0 }
  }
}
```

*(API pricing estimates are calculated offline from published standard rates for reference only.)*

## Development

```bash
npm install
npm run build        # rebuild dist/ (5 zero-dep bundles)
npm run check        # syntax check all JS/MJS files
npm test             # engine, MCP server, CLI, TUI, statusline & Playwright UI tests
npm run validate     # agy plugin validate . --strict --json
```

## License

[MIT](LICENSE)
