# agy-token-analytics (Developer Guide)

Ultra-fast, zero-runtime-dependency offline Token Analytics, prompt cache telemetry, and API cost estimation plugin for Google Antigravity App and CLI.

## Toolchain & Verification

- **Runtime:** Node.js `>= 22.13.0` (built-in `node:sqlite`).
- **Build:** `npm run build` (`npm run build:check` verifies `dist/` has zero drift).
- **Syntax check:** `npm run check`.
- **Tests:** `npm run test:unit` (fast offline unit suite) and `npm test` (includes Playwright UI tests).
- **Plugin manifest validation:** `npm run validate` (`agy plugin validate . --strict --json`).
- **Release bundle:** `npm run pack:release`.
- Keep `package.json`, `plugin.json`, and `src/shared/pricing.mjs` (`ENGINE_VERSION`) versions identical.

## Mandatory Release Note Style (from `v0.3.0`)

Every release entry in `CHANGELOG.md` (automatically extracted as the GitHub Release body by `.github/workflows/release.yml` and rendered in the in-app updater drawer) MUST follow these rules:
- Use only bullet points grouped under `### 新增`, `### 优化`, `### 修复`.
- **Omit any section that has no items** in that release (for example, omit `### 新增` if nothing new was added).
- **Every bullet MUST be a single plain-language sentence understandable by ordinary non-technical users.**
- **Do NOT use CS jargon, acronyms, internal symbol names, or buzzwords** (avoid terms like SQLite, NTFS, statSync, Worker, ETag, Wire v2, MCP, annotations, DOM, CSS, color-mix, localStorage, JSON, etc.).
