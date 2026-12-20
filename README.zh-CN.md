<div align="center">
  <img src="assets/logo.svg" width="64" height="64" alt="agy-token-analytics logo" />
  <h1>agy-token-analytics</h1>
  <p><strong>专为 Google Antigravity App 与 CLI 打造的极速、100% 离线 Token 消耗与 Prompt Cache 遥测插件。</strong></p>
  <p>
    <a href="README.md">English</a> ·
    <a href="#核心特性">核心特性</a> ·
    <a href="#性能基准">性能基准</a> ·
    <a href="#安装方式">安装方式</a> ·
    <a href="#cli-与实时-tui">CLI 与 TUI</a> ·
    <a href="#mcp-工具">MCP 工具</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-v0.2.1-cf623c" alt="v0.2.1" />
    <img src="https://img.shields.io/badge/node-%3E%3D22.13-1d754e" alt="Node >= 22.13" />
    <img src="https://img.shields.io/badge/runtime%20deps-0-316696" alt="零运行依赖" />
    <img src="https://img.shields.io/badge/network-本地遥测%20·%20可选更新检查-181816" alt="本地遥测与可选更新检查" />
    <img src="https://img.shields.io/badge/license-MIT-6a50ab" alt="MIT License" />
  </p>
</div>

---

<p align="center">
  <img src="assets/screenshots/dashboard-dark.png" width="100%" alt="Token Analytics 仪表盘 — 深色模式" />
</p>

## 界面预览

<p align="center">
  <img src="assets/screenshots/dashboard-light.png" width="100%" alt="Token Analytics 仪表盘 — 浅色模式" />
</p>

<table>
  <tr>
    <td width="64%" valign="top">
      <img src="assets/screenshots/activity-heatmap.png" width="100%" alt="近 26 周贡献热力图与 24 小时节律" />
      <p align="center"><sub>近 26 周贡献热力图与 24 小时活跃节律</sub></p>
    </td>
    <td width="36%" rowspan="2" valign="top">
      <img src="assets/screenshots/aux-pane.png" width="100%" alt="窄侧栏 aux_pane 响应式布局" />
      <p align="center"><sub>窄侧栏 <code>aux_pane</code> 适配（420px）</sub></p>
    </td>
  </tr>
  <tr>
    <td width="64%" valign="top">
      <img src="assets/screenshots/session-drawer.png" width="100%" alt="会话详情滑出抽屉" />
      <p align="center"><sub>会话详情抽屉（模型构成、子 Agent 与 <code>/btw</code>）</sub></p>
    </td>
  </tr>
</table>

> *以上截图均由 `node scripts/generate-screenshots.mjs` 基于纯合成演示数据渲染，不含任何真实个人记录。*

## 核心特性

- **App + CLI 双端通用原生插件**：零运行依赖（`plugin.json` + `mcp_config.json` + `skills/`），无需 `npm install`。在 Antigravity App（全局页 + 右侧 `aux_pane`）、IDE 与 `agy` CLI（`usage_report`、`--statusline`、`--tui`、`--serve`）全端可用。
- **全新重设计的精密遥测仪表盘**：自适应浅色（暖白/羊皮纸）与深色（黑曜石墨）双主题，继承宿主 CSS 变量：
  - **非对称 Hero KPI**：一眼看清等效消耗、参考 API 估价（`≈ API $`）、**Prompt Cache 节省费用（`Saved $`）**、SVG 命中率圆弧仪表盘与 14 日迷你折线。
  - **全宽每日遥测视图**：默认堆叠柱状趋势图 + 7 日均线（支持多日合并筛选），一键切换 **26 周热力图 + 24 小时节律** 和 **缓存命中率曲线**（带 80% 预警基准线）。
  - **模型估价与场景环形图**：等宽表格右对齐数值、配额池分组（`Gemini` / `Argon` / `Claude & GPT`）、默认 Top 8 折叠与右侧效率摘要 2×2 配平。
  - **会话详情抽屉 & 单价设置抽屉**：点击任意会话查看逐模型/逐日/子代理明细并一键复制 ID；点击 `Rates` 透明查看并自定义 `$/1M` API 单价覆盖。
  - **一键导出 & 快捷键**：支持复制 Markdown、下载 CSV / JSON；支持 `/` 搜索、`r` 刷新、`Esc` 关闭抽屉。
- **严谨口径**：同时扫描 App 与 CLI 双库；对 `/btw` 支线快照（`trajectory_type === 22`）精确去重并折叠到父会话；计入 `step_type === 23` 上下文压缩开销与 `MEMORY.md` / `knowledge/` 记忆归因。
- **本地只读零锁 + 原地一键更新**：统计数据 100% 在本地通过 `immutable=1` 只读 URI 扫描，绝不上传、绝不锁定或改写 0 字节 `-wal`。右上角内置版本更新抽屉，默认每 12 小时在后台静默检查 GitHub Releases（可一键关闭）；确认更新后在**当前老版本所在盘符/目录**同盘暂存、校验 SHA-256 并原子覆盖，`PLUGIN_DATA` 内的缓存库与自定义单价完整保留。

## 性能基准

基于真实本地 **663 个 SQLite 会话库（5.3 GB、28,293 次调用、42.1 亿缓存读取 Token）** 的实测对比，调用数、Token 总量与估价与原版 **0 误差对齐**：

| 指标 | 旧版 JSON 引擎 | `agy-token-analytics` v0.1.0 | 提升幅度 |
| :--- | ---: | ---: | ---: |
| **冷扫全量** | `5,591 ms` | **`283 ms`** | **19.8×**（`worker_threads` 并行 + `immutable=1`） |
| **冷启动读缓存** | `218 ms` | **`24.7 ms`** | **8.8×**（SQLite WAL 缓存） |
| **热态监听查询** | `184 ms` | **`0.07 ms`** | **2,634×**（`fs.watch` + 内存快照） |
| **磁盘缓存体积** | `8.69 MB` JSON | **`1.41 MB` SQLite WAL** | **6.2× 更小** |
| **MCP 传输体积** | `765 KB` | **`153 KB` Wire v2** | **5.0× 更小**（ETag 命中仅 `~200 B`） |
| **前端单文件体积** | `750 KiB` | **`340 KiB`** | **2.2× 更小** |

## 安装方式

要求 **Node.js >= 22.13.0**（使用内置 `node:sqlite`）。`dist/` 目录已预构建提交，安装后即开即用。

```bash
# 方式一：通过 agy CLI 安装
agy plugin install https://github.com/pumblus/agy-token-analytics

# 方式二：直接克隆到全局插件目录
git clone https://github.com/pumblus/agy-token-analytics.git ~/.gemini/config/plugins/agy-token-analytics

# 校验插件清单（0 error / 0 warning）
agy plugin validate ~/.gemini/config/plugins/agy-token-analytics --strict
```

## CLI 与实时 TUI

```bash
# 终端彩色概览（KPI、缓存节省、14 日趋势条、Top 模型与项目）
node ~/.gemini/config/plugins/agy-token-analytics/bin/cli.mjs

# 常用视图与筛选
node .../bin/cli.mjs --models --days=7
node .../bin/cli.mjs --projects --scope=cli
node .../bin/cli.mjs --low-cache
node .../bin/cli.mjs --hourly --json

# 实时交互式 TUI（自动适配 36–46 列窄分屏与全屏模式）
node .../bin/cli.mjs --tui

# 本地浏览器启动完整交互仪表盘（http://127.0.0.1:4789）
node .../bin/cli.mjs --serve

# 命令行检查并原地更新当前安装目录
node .../bin/cli.mjs --check-update
node .../bin/cli.mjs --update
```

### AGY CLI 原生底部状态条（`--statusline`，`< 3ms`）

> AGY CLI 目前未向插件开放左侧 Agent View 内部的 UI 槽位。官方零侵入的常驻方案是通过 `settings.json` 的 `statusLine` 并开启 `"stack_with_default": true`（保留原有配额与 `ctx` 提示），或配合终端分屏运行 `--tui`。

查看一键复制配置：

```bash
node ~/.gemini/config/plugins/agy-token-analytics/bin/cli.mjs --print-statusline-cmd
```

在 `~/.gemini/antigravity-cli/settings.json` 中添加：

```json
{
  "statusLine": {
    "type": "command",
    "command": "node ~/.gemini/config/plugins/agy-token-analytics/bin/cli.mjs --statusline",
    "stack_with_default": true
  }
}
```

输出效果（自动按终端宽度伸缩，加 `--lines=2` 可多显示一行主力模型与当前会话实时估算）：

```text
◆ Token 30d 75.1M · API $158 · Saved $477 (89% cache) · Today 4.9M ($11) · ▁▃▅▂▇▄█
```

## MCP 工具

| 工具名 | 可见性 | 说明 |
| :--- | :--- | :--- |
| `open_usage` | 模型 + App 入口（`global`、`aux_pane`） | 打开交互式 MCP App 仪表盘并返回精简 Markdown 概览 |
| `usage_report` | 模型 + CLI | 返回结构化 JSON + Markdown 报表（支持 `overview` / `models` / `projects` / `sessions` / `daily` / `scenarios` / `low_cache` / `hourly`） |
| `query_usage` | 仅 App | 返回 Wire v2 压缩数据集（支持 `ifNoneMatchRev` 无变更极速返回） |
| `save_pricing` | 仅 App | 保存自定义 `$/1M` API 单价覆盖至本地 `config.json` |
| `manage_update` | 仅 App | 后台静默检查 GitHub Releases（12h ETag 节流，带开关），展示当前盘符/安装路径并执行 SHA-256 校验原地覆盖 |

## 许可证

[MIT](LICENSE)
