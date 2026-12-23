/**
 * Sectional DOM renderer for agy-token-analytics.
 * Updates individual regions cleanly without destroying search focus or scroll positions.
 */

import { formatCompactTokens, formatLastActive, formatUsd } from '../shared/format.mjs';
import { ENGINE_VERSION, getPricingCatalog } from '../shared/pricing.mjs';
import {
  esc,
  renderCacheGaugeSvg,
  renderCacheTrendSvg,
  renderHeatmapHtml,
  renderHourlySvg,
  renderMiniSparklineSvg,
  renderScenarioDonutSvg,
  renderTrendSvg
} from './charts.js';
import {
  SCENARIO_META,
  dataState,
  fmtMetricVal,
  getHourlyMetricKey,
  getHourlyMetricVal,
  getMetricVal,
  getViewModel,
  isEn,
  resolveRate,
  uiState
} from './state.js';

export function renderReleaseNotesHtml(rawBody) {
  const lines = String(rawBody || '').split(/\r?\n/);
  const parts = [];
  let inList = false;
  const closeList = () => {
    if (inList) {
      parts.push('</ul>');
      inList = false;
    }
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    const hMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (hMatch) {
      closeList();
      parts.push(`<div class="ta-rn-head">${esc(hMatch[1].trim())}</div>`);
      continue;
    }
    const bMatch = line.match(/^[-*]\s+(.+)$/);
    if (bMatch) {
      if (!inList) {
        parts.push('<ul class="ta-rn-list">');
        inList = true;
      }
      parts.push(`<li>${esc(bMatch[1].trim())}</li>`);
      continue;
    }
    closeList();
    parts.push(`<p class="ta-rn-p">${esc(line)}</p>`);
  }
  closeList();
  return `<div class="ta-update-notes-rich">${parts.join('')}</div>`;
}

const ICONS = {
  logo: `<svg viewBox="0 0 96 96" fill="none"><rect x="18" y="52" width="13" height="24" rx="4" fill="#6BA4DC"/><rect x="36" y="37" width="13" height="39" rx="4" fill="#4CC990"/><rect x="54" y="25" width="13" height="51" rx="4" fill="#E47D56"/><rect x="72" y="43" width="8" height="33" rx="4" fill="#A78BFA"/><path d="M18 42L36 28L54 18L72 33L80 24" stroke="#FAF9F5" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>`,
  download: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  dollar: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>`,
  sun: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32l1.41-1.41"/></svg>`,
  moon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
  search: `<svg class="ta-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`,
  close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  update: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 16V8"/><path d="m8.5 11.5 3.5-3.5 3.5 3.5"/></svg>`
};

function scenLabel(key) {
  const m = SCENARIO_META[key];
  return m ? (isEn() ? m.en : m.zh) : key;
}

function scenDesc(key) {
  const m = SCENARIO_META[key];
  return m ? (isEn() ? m.descEn : m.descZh) : '';
}

function metricLabel(metric) {
  const en = isEn();
  const map = en
    ? { weighted: 'Equiv. Cost', cost: 'Est. API $', total: 'Total Tokens', billable: 'Net New', calls: 'Calls' }
    : { weighted: '等效成本', cost: '参考 API 价', total: '总 Token', billable: '净增消耗', calls: '调用次数' };
  return map[metric] || map.weighted;
}

export function showToast(msg) {
  let el = document.getElementById('ta-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'ta-toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.setAttribute('data-visible', '1');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    el.setAttribute('data-visible', '0');
  }, 1900);
}

export function ensureSkeleton(panel) {
  const en = isEn();
  const langKey = en ? 'en' : 'zh';
  if (panel.dataset.skeletonLang === langKey && panel.dataset.skeletonReady === '1') return;
  panel.dataset.skeletonReady = '1';
  panel.dataset.skeletonLang = langKey;

  const isStandalone = dataState.mode === 'standalone';
  panel.innerHTML = `
    <div class="ta-shell">
      <header class="ta-header">
        <div class="ta-brand">
          <div class="ta-brand-mark">${ICONS.logo}</div>
          <div class="ta-title-group">
            <div class="ta-title-row">
              <h1 class="ta-title">${en ? 'Token Analytics' : 'Token 消耗分析'}</h1>
              <span id="ta-status-pill" class="ta-status-pill tnum" data-state="loading">
                <span class="ta-status-dot"></span>
                <span id="ta-status-text">${en ? 'Loading…' : '扫描中…'}</span>
              </span>
            </div>
            <p class="ta-subtitle">${
              en
                ? 'Local read-only SQLite telemetry · usage data never leaves your device'
                : '本地 SQLite 轨迹只读遥测 · 统计数据绝不上传（支持按需检查新版）'
            }</p>
          </div>
        </div>
        <div class="ta-header-actions">
          <div class="ta-seg" id="ta-lang-sw" aria-label="Language">
            <button type="button" class="ta-seg-btn" data-lang="zh">中</button>
            <button type="button" class="ta-seg-btn" data-lang="en">EN</button>
          </div>
          ${
            isStandalone
              ? `<button type="button" id="ta-theme-btn" class="ta-icon-btn ta-icon-btn--square" title="${en ? 'Toggle theme' : '切换明暗主题'}" aria-label="Toggle theme">${ICONS.moon}</button>`
              : ''
          }
          <button type="button" id="ta-update-btn" class="ta-icon-btn ta-icon-btn--update" data-state="idle" title="${
            en ? 'Check for updates & view install directory' : '检查插件更新与当前安装目录'
          }">
            ${ICONS.update}<span id="ta-update-btn-label" class="tnum">v${esc(ENGINE_VERSION)}</span><span id="ta-update-dot" class="ta-update-dot" hidden></span>
          </button>
          <button type="button" id="ta-pricing-btn" class="ta-icon-btn" title="${en ? 'API pricing rates & overrides' : '查看/自定义 API 单价'}">
            ${ICONS.dollar}<span class="ta-btn-lbl">${en ? 'Rates' : '单价'}</span>
          </button>
          <div class="ta-export-wrap">
            <button type="button" id="ta-export-btn" class="ta-icon-btn" title="${en ? 'Export filtered view' : '导出当前筛选数据'}">
              ${ICONS.download}<span class="ta-btn-lbl">${en ? 'Export' : '导出'}</span>
            </button>
            <div id="ta-export-menu" class="ta-menu" hidden>
              <button type="button" class="ta-menu-item" data-export="md"><span>${en ? 'Copy Markdown' : '复制 Markdown'}</span><span class="ta-menu-ext">.md</span></button>
              <button type="button" class="ta-menu-item" data-export="csv"><span>${en ? 'Download CSV' : '下载 CSV'}</span><span class="ta-menu-ext">.csv</span></button>
              <button type="button" class="ta-menu-item" data-export="json"><span>${en ? 'Download JSON' : '下载 JSON'}</span><span class="ta-menu-ext">.json</span></button>
            </div>
          </div>
          <button type="button" id="ta-refresh-btn" class="ta-icon-btn ta-icon-btn--primary" title="${
            en ? 'Incremental refresh (Shift+Click to rebuild cache)' : '增量刷新（按住 Shift 强制全量重建缓存）'
          }">
            ${ICONS.refresh}<span class="ta-btn-lbl">${en ? 'Refresh' : '刷新'}</span>
          </button>
        </div>
      </header>

      <div class="ta-control-strip">
        <div class="ta-control-group">
          <div class="ta-seg" id="ta-metric-sw">
            <button type="button" class="ta-seg-btn" data-metric="weighted" data-tip-metric="weighted">${en ? 'Equiv.' : '等效'}</button>
            <button type="button" class="ta-seg-btn" data-metric="cost" data-tip-metric="cost">${en ? 'API $' : '估价 $'}</button>
            <button type="button" class="ta-seg-btn" data-metric="total" data-tip-metric="total">${en ? 'Total' : '总量'}</button>
            <button type="button" class="ta-seg-btn" data-metric="billable" data-tip-metric="billable">${en ? 'Net New' : '净增'}</button>
            <button type="button" class="ta-seg-btn" data-metric="calls" data-tip-metric="calls">${en ? 'Calls' : '调用'}</button>
          </div>
          <div class="ta-seg" id="ta-scope-sw" hidden>
            <button type="button" class="ta-seg-btn" data-scope="all">${en ? 'All' : '全部'}</button>
            <button type="button" class="ta-seg-btn" data-scope="app">App</button>
            <button type="button" class="ta-seg-btn" data-scope="cli">CLI</button>
          </div>
        </div>
        <div class="ta-seg" id="ta-range-sw">
          <button type="button" class="ta-seg-btn" data-range="1">${en ? '1d' : '今日'}</button>
          <button type="button" class="ta-seg-btn" data-range="7">${en ? '7d' : '7天'}</button>
          <button type="button" class="ta-seg-btn" data-range="30">${en ? '30d' : '30天'}</button>
          <button type="button" class="ta-seg-btn" data-range="90">${en ? '90d' : '90天'}</button>
          <button type="button" class="ta-seg-btn" data-range="365">${en ? 'All' : '全部'}</button>
        </div>
      </div>

      <div id="ta-filter-bar" class="ta-filter-bar" hidden></div>
      <div id="ta-banner" class="ta-banner" hidden></div>

      <section id="ta-kpis" class="ta-kpis"></section>

      <section class="ta-card">
        <div class="ta-card-head">
          <div>
            <h2 class="ta-card-title">${en ? 'Daily Telemetry' : '每日遥测趋势'}</h2>
            <p id="ta-daily-desc" class="ta-card-desc">${
              en ? 'Click dates to filter · Shift+Click to select a continuous span' : '点击日期筛选 · 按住 Shift 点击可连续选中区间'
            }</p>
          </div>
          <div class="ta-seg" id="ta-daily-sw">
            <button type="button" class="ta-seg-btn" data-dmode="trend">${en ? 'Trend' : '趋势图'}</button>
            <button type="button" class="ta-seg-btn" data-dmode="activity">${en ? 'Activity' : '活跃与节律'}</button>
            <button type="button" class="ta-seg-btn" data-dmode="cache">${en ? 'Cache %' : '缓存曲线'}</button>
          </div>
        </div>
        <div id="ta-daily-body" class="ta-daily-body"></div>
        <div id="ta-daily-foot" class="ta-card-foot"></div>
      </section>

      <section class="ta-split">
        <div class="ta-card ta-col-card">
          <div class="ta-card-head">
            <div>
              <h2 class="ta-card-title">${en ? 'Models &amp; Cost' : '模型消耗与估价'}</h2>
              <p class="ta-card-desc">${en ? 'Hover API $ for $/1M rates &amp; cache savings; click row to filter' : '悬停 API $ 查看单价与缓存节省；点击任意行联动筛选'}</p>
            </div>
            <div class="ta-seg" id="ta-model-sw">
              <button type="button" class="ta-seg-btn" data-mg="model">${en ? 'Models' : '模型'}</button>
              <button type="button" class="ta-seg-btn" data-mg="pool">${en ? 'Pools' : '配额池'}</button>
            </div>
          </div>
          <div id="ta-model-hdr"></div>
          <div id="ta-model-list" class="ta-list"></div>
          <div class="ta-card-foot">
            <div class="ta-legend">
              <span class="ta-legend-item"><span class="ta-swatch ta-seg-in"></span>${en ? 'Uncached In' : '新输入'}</span>
              <span class="ta-legend-item"><span class="ta-swatch ta-seg-cache"></span>${en ? 'Cache Read' : '缓存读取'}</span>
              <span class="ta-legend-item"><span class="ta-swatch ta-seg-think"></span>${en ? 'Thinking' : '思考'}</span>
              <span class="ta-legend-item"><span class="ta-swatch ta-seg-out"></span>${en ? 'Output' : '正文回复'}</span>
            </div>
          </div>
        </div>

        <div class="ta-card ta-col-card">
          <div class="ta-card-head">
            <div>
              <h2 class="ta-card-title">${en ? 'Scenarios' : '场景分布'}</h2>
              <p class="ta-card-desc">${en ? 'Click slice or row to cross-filter' : '点击圆环或场景行联动筛选'}</p>
            </div>
          </div>
          <div class="ta-scen-layout">
            <div id="ta-scen-donut" class="ta-donut-wrap"></div>
            <div id="ta-scen-list" class="ta-list"></div>
          </div>
        </div>
      </section>

      <section class="ta-card">
        <div class="ta-card-head">
          <div>
            <h2 class="ta-card-title">${en ? 'Sessions &amp; Projects' : '会话与项目明细'}</h2>
            <p class="ta-card-desc">${
              en ? 'Click any session row to open detail drawer · /btw forks &amp; subagents rolled up' : '点击会话行打开详情抽屉 · 自动折叠子 Agent 与 /btw 支线'
            }</p>
          </div>
          <div class="ta-seg" id="ta-explorer-sw">
            <button type="button" class="ta-seg-btn" data-emode="sessions">${en ? 'Sessions' : '会话'}</button>
            <button type="button" class="ta-seg-btn" data-emode="projects">${en ? 'Projects' : '项目'}</button>
          </div>
        </div>
        <div id="ta-proj-chips" class="ta-proj-chips"></div>
        <div class="ta-toolbar">
          <div class="ta-search-wrap">
            ${ICONS.search}
            <input id="ta-search" class="ta-input" type="text" placeholder="${en ? 'Search session, project, model, or ID…' : '搜索会话标题、项目、模型或 ID…'}" />
            <span class="ta-kbd-hint">/</span>
          </div>
          <select id="ta-sort" class="ta-select">
            <option value="metric">${en ? 'Sort: Active Metric' : '排序：当前指标'}</option>
            <option value="cost">${en ? 'Sort: Est. API $' : '排序：API 估价'}</option>
            <option value="weighted">${en ? 'Sort: Equiv. Cost' : '排序：等效成本'}</option>
            <option value="total">${en ? 'Sort: Total Tokens' : '排序：总 Token'}</option>
            <option value="calls">${en ? 'Sort: Calls' : '排序：调用次数'}</option>
            <option value="lowCache">${en ? 'Sort: Lowest Cache %' : '排序：低缓存优先'}</option>
            <option value="recent">${en ? 'Sort: Most Recent' : '排序：最近活跃'}</option>
          </select>
          <label class="ta-check">
            <input id="ta-lowcache-cb" type="checkbox" />
            <span>${en ? 'Low Cache (<80%)' : '仅低缓存预警'}</span>
          </label>
        </div>
        <div id="ta-sessions-wrap" class="ta-table-wrap">
          <table class="ta-table">
            <thead>
              <tr>
                <th>${en ? 'Session / Project' : '会话 / 项目'}</th>
                <th>${en ? 'Model &amp; Type' : '主力模型'}</th>
                <th class="ta-r ta-hide-sm">${en ? 'Calls' : '调用'}</th>
                <th class="ta-r">${en ? 'Usage' : '消耗'}</th>
                <th class="ta-r">${en ? 'API $' : '估价'}</th>
                <th class="ta-r">${en ? 'Cache' : '缓存'}</th>
                <th class="ta-r ta-hide-sm">${en ? 'Active' : '活跃'}</th>
              </tr>
            </thead>
            <tbody id="ta-sessions-tbody"></tbody>
          </table>
          <div id="ta-sessions-more"></div>
        </div>
        <div id="ta-projects-wrap" class="ta-proj-grid" hidden></div>
      </section>
    </div>

    <div id="ta-drawer-backdrop" class="ta-drawer-backdrop" hidden></div>
    <aside id="ta-drawer" class="ta-drawer" hidden role="dialog" aria-modal="true" aria-label="Details"></aside>
  `;
}

function syncControls(panel) {
  const specs = [
    ['#ta-lang-sw', 'data-lang', uiState.lang],
    ['#ta-metric-sw', 'data-metric', uiState.metric],
    ['#ta-range-sw', 'data-range', String(uiState.rangeDays)],
    ['#ta-daily-sw', 'data-dmode', uiState.dailyMode],
    ['#ta-model-sw', 'data-mg', uiState.modelGroup],
    ['#ta-explorer-sw', 'data-emode', uiState.explorerMode]
  ];
  for (const [sel, attr, val] of specs) {
    panel.querySelectorAll(`${sel} .ta-seg-btn`).forEach((b) => {
      b.classList.toggle('active', b.getAttribute(attr) === val);
    });
  }

  const en = isEn();
  const st = dataState.payload?.stats || dataState.summary?.stats;
  const sc = st?.storeCounts;
  const scopeSw = panel.querySelector('#ta-scope-sw');
  if (scopeSw) {
    const hasCli = Boolean(st?.hasCliStore || (sc && sc.cli > 0));
    scopeSw.hidden = !hasCli;
    scopeSw.querySelectorAll('.ta-seg-btn').forEach((b) => {
      const k = b.getAttribute('data-scope') || 'all';
      b.classList.toggle('active', k === uiState.scope);
      const base = k === 'all' ? (en ? 'All' : '全部') : k === 'app' ? 'App' : 'CLI';
      const cnt = sc && typeof sc[k] === 'number' ? sc[k] : null;
      b.textContent = cnt !== null ? `${base} ${cnt}` : base;
    });
  }

  const themeBtn = panel.querySelector('#ta-theme-btn');
  if (themeBtn) {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    themeBtn.innerHTML = isDark ? ICONS.sun : ICONS.moon;
  }

  const expMenu = panel.querySelector('#ta-export-menu');
  if (expMenu) expMenu.hidden = !uiState.exportMenuOpen;

  const refreshBtn = panel.querySelector('#ta-refresh-btn');
  if (refreshBtn) {
    refreshBtn.disabled = Boolean(dataState.loading);
    const span = refreshBtn.querySelector('span');
    if (span) span.textContent = dataState.loading ? (en ? 'Syncing…' : '刷新中…') : en ? 'Refresh' : '刷新';
  }

  const sessWrap = panel.querySelector('#ta-sessions-wrap');
  const projWrap = panel.querySelector('#ta-projects-wrap');
  if (sessWrap) sessWrap.hidden = uiState.explorerMode !== 'sessions';
  if (projWrap) projWrap.hidden = uiState.explorerMode !== 'projects';

  const si = panel.querySelector('#ta-search');
  if (si && si !== document.activeElement && si.value !== uiState.search) si.value = uiState.search;
  const ss = panel.querySelector('#ta-sort');
  if (ss && ss.value !== uiState.sort) ss.value = uiState.sort;
  const cb = panel.querySelector('#ta-lowcache-cb');
  if (cb && cb.checked !== uiState.onlyLowCache) cb.checked = uiState.onlyLowCache;
}

function renderFilterBar(panel) {
  const en = isEn();
  const bar = panel.querySelector('#ta-filter-bar');
  if (!bar) return;
  const pills = [];
  if (uiState.scope !== 'all') {
    pills.push(['scope', `${en ? 'Scope' : '范围'}: ${uiState.scope.toUpperCase()}`, '']);
  }
  const sortedDates = [...uiState.selectedDates].sort();
  if (sortedDates.length > 0 && sortedDates.length <= 4) {
    for (const dt of sortedDates) pills.push(['date', dt, dt]);
  } else if (sortedDates.length > 4) {
    pills.push(['dates', `${sortedDates.length} ${en ? 'dates' : '天'} (${sortedDates[0]}…${sortedDates[sortedDates.length - 1]})`, '']);
  }
  if (uiState.selectedProject !== 'ALL') {
    const pName = dataState.payload?.projects?.find((p) => p.key === uiState.selectedProject)?.name || uiState.selectedProject;
    pills.push(['project', `${en ? 'Project' : '项目'}: ${pName}`, '']);
  }
  if (uiState.selectedModel) {
    const dName = uiState.modelGroup === 'pool' && uiState.selectedModel === 'Claude' ? 'Claude & GPT' : uiState.selectedModel;
    pills.push(['model', dName, '']);
  }
  if (uiState.selectedScenario) {
    pills.push(['scenario', scenLabel(uiState.selectedScenario), '']);
  }
  if (pills.length === 0) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;
  bar.innerHTML =
    `<span class="ta-filter-lbl">${en ? 'Filters' : '已筛选'}</span>` +
    pills
      .map(
        ([k, lbl, dt]) =>
          `<button type="button" class="ta-filter-chip" data-clear-filter="${k}"${dt ? ` data-clear-date="${esc(dt)}"` : ''}><span>${esc(lbl)}</span><span style="opacity:.6">×</span></button>`
      )
      .join('') +
    `<button type="button" class="ta-filter-clear" id="ta-clear-all">${en ? 'Clear all' : '清除全部'}</button>`;
}

function renderKpis(panel, vm) {
  const en = isEn();
  const el = panel.querySelector('#ta-kpis');
  if (!el) return;
  if (!vm) {
    el.innerHTML = Array.from({ length: 4 })
      .map(() => `<div class="ta-card ta-kpi"><div class="ta-skeleton" style="width:45%"></div><div class="ta-skeleton" style="height:28px;width:65%"></div><div class="ta-skeleton" style="width:80%"></div></div>`)
      .join('');
    return;
  }
  const { kpi } = vm;
  const tokSum = Math.max(1, kpi.inTok + kpi.cacheRead + kpi.outTok);
  const respTok = Math.max(0, kpi.outTok - kpi.thinkTok);
  const inP = (kpi.inTok / tokSum) * 100;
  const cP = (kpi.cacheRead / tokSum) * 100;
  const tP = (kpi.thinkTok / tokSum) * 100;
  const oP = Math.max(0, 100 - inP - cP - tP);

  const heroVal = uiState.metric === 'cost' ? formatUsd(kpi.costUsd, { mode: 'pill' }) : fmtMetricVal(kpi, uiState.metric);
  const apiCostStr = formatUsd(kpi.costUsd, { mode: 'pill' });
  const savedStr = formatUsd(kpi.cacheSavedUsd, { mode: 'pill' });
  const ratePct = kpi.cacheRate !== null ? `${(kpi.cacheRate * 100).toFixed(1)}%` : '--';
  const thinkPct = kpi.outTok > 0 ? `${Math.round((kpi.thinkTok / kpi.outTok) * 100)}%` : '0%';
  const peakText = kpi.peakDay ? `${kpi.peakDay.date.slice(5)} · ${fmtMetricVal(kpi.peakDay, uiState.metric, { compact: true })}` : '--';

  const appCliTotal = Math.max(1, kpi.storeSplit.app + kpi.storeSplit.cli);
  const appPct = Math.round((kpi.storeSplit.app / appCliTotal) * 100);
  const hasCli = kpi.storeSplit.cli > 0;

  el.innerHTML =
    // Card 1: Asymmetric Hero Spend / Volume + Cache Savings
    `<div class="ta-card ta-kpi">` +
    `<div class="ta-kpi-head"><span class="ta-kpi-label">${esc(metricLabel(uiState.metric))}</span>` +
    `<div class="ta-kpi-badges">` +
    `<span class="ta-badge ta-badge--cost tnum" data-tip-kpi-cost="1">${en ? '≈ API ' : '折算 '}${esc(apiCostStr)}</span>` +
    (kpi.cacheSavedUsd > 0.01
      ? `<span class="ta-badge ta-badge--saved tnum" title="${en ? 'Estimated API spend avoided via prompt cache reuse' : '通过 Prompt 缓存命中节省的参考 API 费用'}">${en ? 'Saved ' : '省 '}${esc(savedStr)}</span>`
      : '') +
    `</div></div>` +
    `<div class="ta-kpi-hero-row"><div class="ta-kpi-val ta-kpi-val--hero tnum">${esc(heroVal)}</div>` +
    (kpi.deltaMetricPct !== null && Number.isFinite(kpi.deltaMetricPct)
      ? `<span class="ta-delta-pill ${kpi.deltaMetricPct > 2 ? 'ta-delta-pill--up' : kpi.deltaMetricPct < -2 ? 'ta-delta-pill--down' : 'ta-delta-pill--flat'} tnum" title="${en ? `vs previous ${kpi.prevWindowDays}d` : `较前 ${kpi.prevWindowDays} 天`}">${kpi.deltaMetricPct >= 0 ? '↑' : '↓'}${Math.abs(kpi.deltaMetricPct).toFixed(Math.abs(kpi.deltaMetricPct) >= 10 ? 0 : 1)}%</span>`
      : '') +
    `</div>` +
    `<div class="ta-bar-track">` +
    `<div class="ta-seg-in" style="width:${inP.toFixed(1)}%"></div>` +
    `<div class="ta-seg-cache" style="width:${cP.toFixed(1)}%"></div>` +
    `<div class="ta-seg-think" style="width:${tP.toFixed(1)}%"></div>` +
    `<div class="ta-seg-out" style="width:${oP.toFixed(1)}%"></div>` +
    `</div>` +
    `<div class="ta-kpi-foot tnum"><span>${en ? `In ${formatCompactTokens(kpi.inTok)} · Cache ${formatCompactTokens(kpi.cacheRead)} · Out ${formatCompactTokens(kpi.outTok)}` : `新入 ${formatCompactTokens(kpi.inTok)} · 缓读 ${formatCompactTokens(kpi.cacheRead)} · 输出 ${formatCompactTokens(kpi.outTok)}`}</span><span>${kpi.calls.toLocaleString('en-US')} ${en ? 'calls' : '次'}</span></div>` +
    `</div>` +

    // Card 2: Cache Efficiency Arc Gauge
    `<div class="ta-card ta-kpi">` +
    `<div class="ta-kpi-head"><span class="ta-kpi-label">${en ? 'Cache Efficiency' : '缓存命中率'}</span>` +
    (kpi.lowCacheSessionCount > 0
      ? `<button type="button" class="ta-badge ta-badge--warn tnum" data-jump-lowcache="1">${kpi.lowCacheSessionCount} ${en ? 'alerts' : '预警'}</button>`
      : `<span class="ta-badge ta-badge--muted">${en ? 'Healthy' : '健康'}</span>`) +
    `</div>` +
    `<div class="ta-gauge-row"><div style="display:flex;align-items:baseline;gap:6px;flex-wrap:wrap"><div class="ta-kpi-val tnum">${ratePct}</div>` +
    (kpi.deltaCachePp !== null && Number.isFinite(kpi.deltaCachePp)
      ? `<span class="ta-delta-pill ${kpi.deltaCachePp >= 0.5 ? 'ta-delta-pill--good' : kpi.deltaCachePp <= -0.5 ? 'ta-delta-pill--warn' : 'ta-delta-pill--flat'} tnum" title="${en ? `vs previous ${kpi.prevWindowDays}d` : `较前 ${kpi.prevWindowDays} 天`}">${kpi.deltaCachePp >= 0 ? '+' : ''}${kpi.deltaCachePp.toFixed(1)}pp</span>`
      : '') +
    `</div>${renderCacheGaugeSvg(kpi.cacheRate)}</div>` +
    `<div class="ta-kpi-foot tnum"><span>${en ? `Think ${formatCompactTokens(kpi.thinkTok)} (${thinkPct} out)` : `思考 ${formatCompactTokens(kpi.thinkTok)} (${thinkPct})`}</span><span>${formatCompactTokens(respTok)} ${en ? 'resp' : '正文'}</span></div>` +
    `</div>` +

    // Card 3: Velocity & Mini Sparkline
    `<div class="ta-card ta-kpi">` +
    `<div class="ta-kpi-head"><span class="ta-kpi-label">${en ? 'Velocity &amp; Streak' : '活跃与节奏'}</span>` +
    `<span class="ta-badge tnum">${vm.heatmap.streak}${en ? 'd streak' : ' 天连更'}</span></div>` +
    `<div class="ta-kpi-val tnum">${kpi.activeDays} <span class="ta-kpi-unit">/ ${kpi.windowDays}${en ? 'd' : '天'}</span></div>` +
    renderMiniSparklineSvg(vm.spark14, uiState.metric) +
    `<div class="ta-kpi-foot tnum"><span>${en ? 'Peak ' : '峰值 '}${esc(peakText)}</span><span>${en ? 'Avg ' : '日均 '}${esc(uiState.metric === 'cost' ? formatUsd(kpi.avgDaily, { mode: 'cell' }) : formatCompactTokens(kpi.avgDaily))}</span></div>` +
    `</div>` +

    // Card 4: Coverage Footprint
    `<div class="ta-card ta-kpi">` +
    `<div class="ta-kpi-head"><span class="ta-kpi-label">${en ? 'Footprint' : '归因覆盖'}</span>` +
    `<span class="ta-badge ta-badge--muted tnum">${kpi.projectCount} ${en ? 'projects' : '项目'}</span></div>` +
    `<div class="ta-kpi-val tnum">${kpi.mainSessions} <span class="ta-kpi-unit">${en ? 'sessions' : '主会话'}</span></div>` +
    (hasCli
      ? `<div class="ta-bar-track ta-bar-track--thin"><div class="ta-seg-cache" style="width:${appPct}%"></div><div class="ta-seg-in" style="width:${100 - appPct}%"></div></div>`
      : `<div class="ta-bar-track ta-bar-track--thin"><div class="ta-seg-cache" style="width:100%"></div></div>`) +
    `<div class="ta-kpi-foot tnum"><span>${en ? `${kpi.subagentCount} sub · ${kpi.btwCount} /btw` : `${kpi.subagentCount} 子代理 · ${kpi.btwCount} 支线`}</span><span>${hasCli ? `App ${appPct}% · CLI ${100 - appPct}%` : 'App 100%'}</span></div>` +
    `</div>`;
}

function renderDaily(panel, vm) {
  const en = isEn();
  const body = panel.querySelector('#ta-daily-body');
  const foot = panel.querySelector('#ta-daily-foot');
  if (!body || !foot) return;
  if (!vm) {
    body.innerHTML = `<div class="ta-skeleton" style="height:170px"></div>`;
    return;
  }

  if (uiState.dailyMode === 'activity') {
    const hKey = getHourlyMetricKey(uiState.metric);
    const hNote =
      hKey === 'calls'
        ? en ? 'calls' : '按调用'
        : hKey === 'total'
          ? en ? 'total' : '按总量'
          : en ? 'equiv.' : '按等效';
    const peakHour = vm.hourlyBins.reduce(
      (b, x) => (getHourlyMetricVal(x, uiState.metric) > getHourlyMetricVal(b, uiState.metric) ? x : b),
      vm.hourlyBins[0]
    );
    const peakVal = getHourlyMetricVal(peakHour, uiState.metric);
    body.innerHTML =
      `<div class="ta-activity-split">` +
      `<div class="ta-activity-col">` +
      `<div class="ta-subhead"><span>${en ? '26-Week Contribution Grid' : '近 26 周贡献热力图'}</span>` +
      `<span class="ta-legend" style="gap:3px;font-weight:400;font-size:10px;"><span>${en ? 'Less' : '少'}</span><span class="ta-hm-sw" data-lvl="0"></span><span class="ta-hm-sw" data-lvl="1"></span><span class="ta-hm-sw" data-lvl="2"></span><span class="ta-hm-sw" data-lvl="3"></span><span class="ta-hm-sw" data-lvl="4"></span><span>${en ? 'More' : '多'}</span></span></div>` +
      renderHeatmapHtml(vm.heatmap, uiState.selectedDates.size > 0) +
      `</div>` +
      `<div class="ta-activity-col">` +
      `<div class="ta-subhead"><span>${en ? `24h Rhythm (${hNote})` : `24 小时节律（${hNote}）`}</span><span class="tnum" style="font-weight:400;color:var(--ta-subtle);">${peakHour && peakVal > 0 ? `${en ? 'Peak' : '高峰'} ${String(peakHour.hour).padStart(2, '0')}:00` : '--'}</span></div>` +
      renderHourlySvg(vm.hourlyBins, uiState.metric) +
      `</div></div>`;
    foot.innerHTML =
      `<span class="tnum">${en ? 'Streak:' : '连续活跃：'} <strong style="color:var(--ta-ink)">${vm.heatmap.streak}${en ? 'd' : ' 天'}</strong></span>` +
      `<span>${en ? 'Click cells to toggle · Shift+Click for range' : '点击格子切换 · 按住 Shift 可连续选区'}</span>`;
  } else if (uiState.dailyMode === 'cache') {
    body.innerHTML = renderCacheTrendSvg(vm.trendDays);
    foot.innerHTML =
      `<div class="ta-legend">` +
      `<span class="ta-legend-item"><span class="ta-swatch" style="background:var(--ta-sage)"></span>${en ? 'Daily Cache Hit %' : '当日缓存命中率'}</span>` +
      `<span class="ta-legend-item"><span class="ta-swatch" style="background:var(--ta-amber)"></span>${en ? 'Below 80% target' : '低于 80% 预警线'}</span>` +
      `</div>` +
      `<span>${en ? 'Hover to inspect · Click to filter date' : '悬停查看详情 · 点击柱区筛选日期'}</span>`;
  } else {
    body.innerHTML = renderTrendSvg(vm.trendDays, uiState.metric);
    foot.innerHTML =
      `<div class="ta-legend">` +
      (uiState.metric === 'cost'
        ? `<span class="ta-legend-item"><span class="ta-swatch" style="background:var(--ta-ember)"></span>${en ? 'Est. Public API USD' : '参考 API 估价'}</span>`
        : `<span class="ta-legend-item"><span class="ta-swatch ta-seg-in"></span>${en ? 'Uncached In' : '新输入'}</span>` +
          `<span class="ta-legend-item"><span class="ta-swatch ta-seg-cache"></span>${en ? 'Cache Read' : '缓存读取'}</span>` +
          `<span class="ta-legend-item"><span class="ta-swatch ta-seg-think"></span>${en ? 'Thinking' : '思考'}</span>` +
          `<span class="ta-legend-item"><span class="ta-swatch ta-seg-out"></span>${en ? 'Output' : '正文'}</span>`) +
      `<span class="ta-legend-item"><span class="ta-swatch--dash"></span>${en ? '7d Avg' : '7 日均线'}</span>` +
      `</div>` +
      `<span class="tnum">${en ? 'Active Avg' : '活跃日均'}: <strong style="color:var(--ta-ink)">${esc(uiState.metric === 'cost' ? formatUsd(vm.kpi.avgDaily, { mode: 'pill' }) : formatCompactTokens(vm.kpi.avgDaily))}</strong></span>`;
  }
}

function renderModels(panel, vm) {
  const en = isEn();
  const hdr = panel.querySelector('#ta-model-hdr');
  const list = panel.querySelector('#ta-model-list');
  if (!hdr || !list) return;
  const isPool = uiState.modelGroup === 'pool';
  hdr.innerHTML =
    `<div class="ta-model-hdr${isPool ? ' ta-model-hdr--pool' : ''}">` +
    `<span>${isPool ? (en ? 'Pool' : '配额池') : en ? 'Model' : '模型'}</span>` +
    `<span class="ta-r ta-hide-sm">${en ? 'Calls' : '调用'}</span>` +
    `<span class="ta-r ta-hide-sm">${en ? 'Cache' : '缓存'}</span>` +
    `<span class="ta-r">${esc(metricLabel(uiState.metric))}</span>` +
    `<span class="ta-r">${en ? 'API $' : '估价'}</span>` +
    `<span class="ta-r">${en ? 'Share' : '占比'}</span>` +
    `</div>`;

  if (!vm || vm.models.length === 0) {
    list.innerHTML = `<div class="ta-empty">${dataState.loading ? (en ? 'Loading…' : '读取中…') : en ? 'No model records' : '暂无模型数据'}</div>`;
    return;
  }

  const total = Math.max(1e-6, vm.models.reduce((a, m) => a + getMetricVal(m, uiState.metric), 0));
  const maxV = Math.max(1e-6, ...vm.models.map((m) => getMetricVal(m, uiState.metric)));
  const limit = uiState.showAllModels ? vm.models.length : 8;
  const shown = vm.models.slice(0, limit);
  const hiddenCount = vm.models.length - shown.length;

  list.innerHTML =
    shown
      .map((m) => {
        const val = getMetricVal(m, uiState.metric);
        const tokSum = Math.max(1, m.total);
        const resp = Math.max(0, m.outTok - m.thinkTok);
        const inW = (m.inTok / tokSum) * 100;
        const cW = (m.cacheRead / tokSum) * 100;
        const tW = (m.thinkTok / tokSum) * 100;
        const oW = Math.max(0, 100 - inW - cW - tW);
        const title = isPool && m.key === 'Claude' ? 'Claude & GPT' : m.key;
        const callsTxt = m.calls >= 1000 ? `${(m.calls / 1000).toFixed(1)}k` : `${m.calls}`;
        const cacheTxt = m.cacheRate !== null ? `${Math.round(m.cacheRate * 100)}%` : '--';
        const active = uiState.selectedModel === m.key ? ' active' : '';
        return (
          `<div class="ta-row-card${active}" data-model-key="${esc(m.key)}">` +
          `<div class="ta-model-row-inner${isPool ? ' ta-model-row-inner--pool' : ''}">` +
          `<div class="ta-model-name-cell"><span class="ta-pool-dot" data-pool="${esc(m.pool)}"></span><span class="ta-model-name-text ta-ellipsis" title="${esc(title)}">${esc(title)}</span></div>` +
          `<span class="ta-r tnum ta-hide-sm" style="color:var(--ta-muted)">${callsTxt}</span>` +
          `<span class="ta-r tnum ta-hide-sm" style="color:var(--ta-muted)">${cacheTxt}</span>` +
          `<span class="ta-r tnum" style="font-weight:600">${esc(fmtMetricVal(m, uiState.metric, { compact: true }))}</span>` +
          `<span class="ta-r tnum ta-cost-txt" data-tip-model="${esc(m.key)}">${esc(formatUsd(m.costUsd, { mode: 'cell' }))}</span>` +
          `<span class="ta-r tnum" style="color:var(--ta-muted)">${((val / total) * 100).toFixed(1)}%</span>` +
          `</div>` +
          `<div class="ta-row-track"><div class="ta-bar-track ta-bar-track--thin"><div class="ta-bar-inner" style="width:${Math.max(3, (val / maxV) * 100).toFixed(1)}%"><div class="ta-seg-in" style="width:${inW.toFixed(1)}%"></div><div class="ta-seg-cache" style="width:${cW.toFixed(1)}%"></div><div class="ta-seg-think" style="width:${tW.toFixed(1)}%"></div><div class="ta-seg-out" style="width:${oW.toFixed(1)}%"></div></div></div></div>` +
          `</div>`
        );
      })
      .join('') +
    (vm.models.length > 8
      ? `<button type="button" class="ta-more-btn" data-toggle-all-models="1">${
          uiState.showAllModels
            ? en ? 'Show fewer models ▴' : '收起其余模型 ▴'
            : en ? `Show all ${vm.models.length} models (+${hiddenCount}) ▾` : `展开全部 ${vm.models.length} 个模型 (+${hiddenCount}) ▾`
        }</button>`
      : '');
}

function renderScenarios(panel, vm) {
  const en = isEn();
  const donutEl = panel.querySelector('#ta-scen-donut');
  const listEl = panel.querySelector('#ta-scen-list');
  if (!donutEl || !listEl) return;
  if (!vm || vm.scenarios.length === 0) {
    donutEl.innerHTML = '';
    listEl.innerHTML = `<div class="ta-empty">${en ? 'No scenario records' : '暂无场景数据'}</div>`;
    return;
  }

  const total = Math.max(1e-6, vm.scenarios.reduce((a, s) => a + getMetricVal(s, uiState.metric), 0));
  const maxV = Math.max(1e-6, ...vm.scenarios.map((s) => getMetricVal(s, uiState.metric)));
  const topScen = vm.scenarios[0];

  donutEl.innerHTML =
    renderScenarioDonutSvg(vm.scenarios, uiState.metric) +
    `<div class="ta-donut-meta">` +
    `<div class="ta-donut-big tnum">${esc(fmtMetricVal(vm.kpi, uiState.metric))}</div>` +
    `<div class="ta-donut-sub">${en ? 'Leading: ' : '主力场景：'}<strong>${esc(scenLabel(topScen.key))}</strong> (${((getMetricVal(topScen, uiState.metric) / total) * 100).toFixed(0)}%)</div>` +
    `<div class="ta-donut-sub tnum">${vm.kpi.calls.toLocaleString('en-US')} ${en ? 'calls across' : '次调用 ·'} ${vm.scenarios.length} ${en ? 'types' : '类场景'}</div>` +
    `</div>`;

  const gross = vm.kpi.costUsd + vm.kpi.cacheSavedUsd;
  const savingsRatio = gross > 0 ? `${((vm.kpi.cacheSavedUsd / gross) * 100).toFixed(1)}%` : '--';
  const avgPerSess = formatUsd(vm.kpi.costUsd / Math.max(1, vm.kpi.mainSessions), { mode: 'pill' });
  const mSum = Math.max(1e-6, vm.models.reduce((a, m) => a + getMetricVal(m, uiState.metric), 0));
  const topModel = vm.models[0];
  const topModelShare = topModel ? `${((getMetricVal(topModel, uiState.metric) / mSum) * 100).toFixed(1)}%` : '--';
  const thinkShare = vm.kpi.outTok > 0 ? `${((vm.kpi.thinkTok / vm.kpi.outTok) * 100).toFixed(1)}%` : '0%';

  listEl.innerHTML =
    vm.scenarios
      .map((s) => {
        const meta = SCENARIO_META[s.key] || { color: '#7c7a72' };
        const val = getMetricVal(s, uiState.metric);
        const active = uiState.selectedScenario === s.key ? ' active' : '';
        const subChips = s.subAgents.slice(0, 4).map((sa) => `<span class="ta-micro-chip">${esc(sa)}</span>`).join('');
        const moreChip = s.subAgents.length > 4 ? `<span class="ta-micro-chip">+${s.subAgents.length - 4}</span>` : '';
        return (
          `<div class="ta-row-card${active}" data-scen-key="${esc(s.key)}">` +
          `<div class="ta-scen-row-top">` +
          `<div class="ta-scen-name"><span class="ta-swatch" style="background:${meta.color}"></span><span class="ta-ellipsis">${esc(scenLabel(s.key))}</span></div>` +
          `<span class="tnum" style="font-size:11px;color:var(--ta-muted)">${s.calls >= 1000 ? `${(s.calls / 1000).toFixed(1)}k` : s.calls}</span>` +
          `<span class="tnum" style="font-size:11.5px;font-weight:600">${esc(fmtMetricVal(s, uiState.metric, { compact: true }))}</span>` +
          `<span class="tnum" style="font-size:11px;color:var(--ta-muted);width:38px;text-align:right">${((val / total) * 100).toFixed(1)}%</span>` +
          `</div>` +
          `<div class="ta-row-track"><div class="ta-bar-track ta-bar-track--thin"><div class="ta-bar-inner" style="width:${Math.max(3, (val / maxV) * 100).toFixed(1)}%;background:${meta.color}"></div></div></div>` +
          `<div class="ta-scen-sub"><span>${esc(scenDesc(s.key))}</span>${subChips}${moreChip}</div>` +
          `</div>`
        );
      })
      .join('') +
    `<div class="ta-highlights">` +
    `<div class="ta-hl-card"><span class="ta-hl-lbl">${en ? 'Cache Savings Ratio' : '缓存省钱比例'}</span><span class="ta-hl-val tnum" style="color:var(--ta-sage)">${savingsRatio}</span><span class="ta-hl-sub tnum">${en ? `${formatUsd(vm.kpi.cacheSavedUsd, { mode: 'pill' })} avoided` : `省下 ${formatUsd(vm.kpi.cacheSavedUsd, { mode: 'pill' })}`}</span></div>` +
    `<div class="ta-hl-card"><span class="ta-hl-lbl">${en ? 'Avg Cost / Session' : '单会话均价'}</span><span class="ta-hl-val tnum">${esc(avgPerSess)}</span><span class="ta-hl-sub tnum">${vm.kpi.mainSessions} ${en ? 'root sessions' : '主会话'}</span></div>` +
    `<div class="ta-hl-card"><span class="ta-hl-lbl">${en ? 'Top Model Share' : '主力模型占比'}</span><span class="ta-hl-val tnum">${topModelShare}</span><span class="ta-hl-sub" title="${esc(topModel?.key || '--')}">${esc(topModel?.key || '--')}</span></div>` +
    `<div class="ta-hl-card"><span class="ta-hl-lbl">${en ? 'Reasoning Share' : '思考输出占比'}</span><span class="ta-hl-val tnum" style="color:var(--ta-amethyst)">${thinkShare}</span><span class="ta-hl-sub tnum">${formatCompactTokens(vm.kpi.thinkTok)} ${en ? 'think tok' : '思考 Token'}</span></div>` +
    `</div>`;
}

export function renderExplorer(panel, vm = getViewModel()) {
  const en = isEn();
  const chipsEl = panel.querySelector('#ta-proj-chips');
  if (chipsEl) {
    const projects = vm?.scopeProjects || [];
    const visible = [{ key: 'ALL', name: en ? 'All Projects' : '全部项目' }, ...projects.slice(0, 18)];
    chipsEl.innerHTML = visible
      .map(
        (p) =>
          `<button type="button" class="ta-chip${uiState.selectedProject === p.key ? ' active' : ''}" data-proj-key="${esc(p.key)}">${esc(p.name)}</button>`
      )
      .join('');
  }

  const tbody = panel.querySelector('#ta-sessions-tbody');
  const moreEl = panel.querySelector('#ta-sessions-more');
  if (tbody) {
    if (!vm || vm.sessions.length === 0) {
      const hasAnyFilter =
        Boolean(uiState.search) ||
        uiState.onlyLowCache ||
        uiState.scope !== 'all' ||
        uiState.selectedDates.size > 0 ||
        uiState.selectedProject !== 'ALL' ||
        Boolean(uiState.selectedModel) ||
        Boolean(uiState.selectedScenario);
      tbody.innerHTML = `<tr><td colspan="7" class="ta-empty">${
        dataState.loading
          ? en ? 'Scanning local SQLite databases…' : '正在扫描本地会话库…'
          : `${en ? 'No matching sessions' : '当前筛选下没有匹配的会话'}${
              hasAnyFilter
                ? ` <button type="button" class="ta-empty-clear" id="ta-empty-clear-btn">${en ? 'Clear filters' : '清除筛选'}</button>`
                : ''
            }`
      }</td></tr>`;
      if (moreEl) moreEl.innerHTML = '';
    } else {
      const limit = Math.max(100, uiState.sessionLimit || 100);
      const visibleSessions = vm.sessions.slice(0, limit);
      const rows = [];
      for (const s of visibleSessions) {
        const hasKids = s.children.length > 0;
        const isExp = uiState.expandedIds.has(s.id);
        const tot = Math.max(1, s.total);
        const inP = (s.inTok / tot) * 100;
        const cP = (s.cacheRead / tot) * 100;
        const oP = Math.max(0, 100 - inP - cP);
        const rateTxt = s.cacheRate !== null ? `${(s.cacheRate * 100).toFixed(1)}%` : '--';
        const kidTag =
          s.subagentChildCount && s.btwChildCount
            ? `${s.subagentChildCount} sub · ${s.btwChildCount} /btw`
            : s.subagentChildCount
              ? `+${s.subagentChildCount} sub`
              : s.btwChildCount
                ? `+${s.btwChildCount} /btw`
                : '';

        rows.push(
          `<tr class="ta-sess-row" data-inspect-session="${esc(s.id)}">` +
            `<td class="ta-sess-td"><div class="ta-sess-cell">` +
            (hasKids
              ? `<button type="button" class="ta-exp-btn" data-toggle-sub="${esc(s.id)}" aria-label="Expand">${isExp ? '▾' : '▸'}</button>`
              : `<span class="ta-exp-pad"></span>`) +
            `<div style="min-width:0;flex:1 1 auto">` +
            `<div class="ta-sess-title" title="${esc(s.title)}">${esc(s.title)}</div>` +
            `<div class="ta-sess-meta">` +
            `<span class="mono" style="padding:1px 5px;border-radius:4px;background:var(--ta-well);color:var(--ta-muted)">${esc(s.projectName)}</span>` +
            (s.source === 'cli' ? `<span class="mono" style="padding:1px 5px;border-radius:4px;background:var(--ta-ember-soft);color:var(--ta-ember)">CLI</span>` : '') +
            (kidTag ? `<span class="tnum" style="padding:1px 5px;border-radius:4px;background:var(--ta-well);color:var(--ta-ink)">${esc(kidTag)}</span>` : '') +
            `<span class="mono">${esc(s.id.slice(0, 8))}</span>` +
            `</div></div></div></td>` +
            `<td style="white-space:nowrap"><div class="ta-ellipsis" style="max-width:170px;font-size:11.5px">${esc(s.primaryModel || '--')}</div><div style="font-size:10.5px;color:var(--ta-subtle);margin-top:2px">${esc(scenLabel(s.primaryScenario))}</div></td>` +
            `<td class="ta-r tnum ta-hide-sm" style="color:var(--ta-muted)">${s.calls}</td>` +
            `<td class="ta-r"><div class="tnum" style="font-weight:600">${esc(fmtMetricVal(s, uiState.metric, { compact: true }))}</div><div class="ta-mini-bar"><div class="ta-seg-in" style="width:${inP.toFixed(1)}%"></div><div class="ta-seg-cache" style="width:${cP.toFixed(1)}%"></div><div class="ta-seg-out" style="width:${oP.toFixed(1)}%"></div></div></td>` +
            `<td class="ta-r tnum" style="color:var(--ta-muted)">${esc(formatUsd(s.costUsd, { mode: 'cell' }))}</td>` +
            `<td class="ta-r tnum"><span class="${s.lowCacheWarning ? 'ta-lowcache' : ''}">${rateTxt}</span></td>` +
            `<td class="ta-r tnum ta-hide-sm" style="color:var(--ta-subtle);font-size:11px">${esc(formatLastActive(s.lastTs, uiState.lang))}</td>` +
            `</tr>`
        );

        if (hasKids && isExp) {
          for (const c of s.children) {
            rows.push(
              `<tr class="ta-subrow">` +
                `<td class="ta-sess-td" style="padding-left:28px"><div style="display:flex;align-items:center;gap:6px;min-width:0"><span style="color:var(--ta-subtle)">↳</span><span class="mono" style="padding:1px 5px;border-radius:4px;background:var(--ta-well);color:var(--ta-muted)">${esc(c.agentName)}</span><span class="ta-ellipsis" style="color:var(--ta-muted)" title="${esc(c.title)}">${esc(c.title)}</span></div></td>` +
                `<td style="color:var(--ta-subtle);font-size:11px"><div class="ta-ellipsis" style="max-width:170px">${esc(c.primaryModel || '--')}</div></td>` +
                `<td class="ta-r tnum ta-hide-sm" style="color:var(--ta-subtle)">${c.calls}</td>` +
                `<td class="ta-r tnum" style="color:var(--ta-muted)">${esc(fmtMetricVal(c, uiState.metric, { compact: true }))}</td>` +
                `<td class="ta-r tnum" style="color:var(--ta-subtle)">${esc(formatUsd(c.costUsd, { mode: 'cell' }))}</td>` +
                `<td class="ta-r tnum" style="color:var(--ta-subtle)">${c.cacheRate !== null ? `${(c.cacheRate * 100).toFixed(1)}%` : '--'}</td>` +
                `<td class="ta-r ta-hide-sm" style="color:var(--ta-subtle);font-size:10.5px">${c.isSideQuestion ? '/btw' : en ? 'sub' : '子'}</td>` +
                `</tr>`
            );
          }
        }
      }
      tbody.innerHTML = rows.join('');
      if (moreEl) {
        const remaining = vm.sessions.length - visibleSessions.length;
        moreEl.innerHTML =
          remaining > 0
            ? `<button type="button" class="ta-more-btn" data-more-sessions="1">${
                en
                  ? `Showing ${visibleSessions.length} of ${vm.sessions.length} sessions · Show more (+${Math.min(100, remaining)}) ▾`
                  : `已显示 ${visibleSessions.length} / 共 ${vm.sessions.length} 条会话 · 加载更多 (+${Math.min(100, remaining)}) ▾`
              }</button>`
            : vm.sessions.length > 100
              ? `<div class="ta-sessions-count tnum">${en ? `All ${vm.sessions.length} sessions shown` : `已显示全部 ${vm.sessions.length} 条会话`}</div>`
              : '';
      }
    }
  }

  const projWrap = panel.querySelector('#ta-projects-wrap');
  if (projWrap) {
    if (!vm || vm.projectsSummary.length === 0) {
      projWrap.innerHTML = `<div class="ta-empty" style="grid-column:1/-1">${en ? 'No project data' : '暂无项目数据'}</div>`;
    } else {
      const pSum = Math.max(1e-6, vm.projectsSummary.reduce((a, p) => a + getMetricVal(p, uiState.metric), 0));
      projWrap.innerHTML = vm.projectsSummary
        .map((p) => {
          const share = (getMetricVal(p, uiState.metric) / pSum) * 100;
          const rate = p.cacheRate !== null ? `${(p.cacheRate * 100).toFixed(1)}%` : '--';
          return (
            `<div class="ta-proj-card" data-proj-card="${esc(p.key)}">` +
            `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><span class="mono ta-ellipsis" style="font-weight:600;font-size:12.5px">${esc(p.name)}</span><span class="tnum" style="font-weight:650">${esc(fmtMetricVal(p, uiState.metric))}</span></div>` +
            `<div class="ta-bar-track ta-bar-track--thin"><div class="ta-seg-in" style="width:${Math.max(4, share).toFixed(1)}%"></div></div>` +
            `<div class="tnum" style="display:flex;justify-content:space-between;gap:6px;font-size:11px;color:var(--ta-muted)"><span>${p.sessionsCount} ${en ? 'sess' : '会话'} · ${p.calls} ${en ? 'calls' : '次'}</span><span>${esc(formatUsd(p.costUsd, { mode: 'pill' }))} · ${rate}</span></div>` +
            `<div class="ta-ellipsis" style="font-size:10.5px;color:var(--ta-subtle)">${en ? 'Top:' : '主力：'} ${esc(p.topModel || '--')} (${share.toFixed(1)}%)</div>` +
            `</div>`
          );
        })
        .join('');
    }
  }
}

export function renderUpdateButton(panel) {
  const btn = panel.querySelector('#ta-update-btn');
  const lbl = panel.querySelector('#ta-update-btn-label');
  const dot = panel.querySelector('#ta-update-dot');
  if (!btn || !lbl || !dot) return;
  const en = isEn();
  const info = dataState.update.info;
  const installedVer = info?.installedVersion || ENGINE_VERSION;
  const hasUpdate = Boolean(info?.hasUpdate && info?.latest?.version);
  const restartRequired = Boolean(info?.restartRequired || dataState.update.applyResult?.ok);

  if (restartRequired) {
    btn.setAttribute('data-state', 'restart');
    lbl.textContent = en ? 'Restart' : '待重启';
    dot.hidden = false;
  } else if (hasUpdate) {
    btn.setAttribute('data-state', 'available');
    lbl.textContent = `v${info.latest.version}`;
    dot.hidden = false;
  } else {
    btn.setAttribute('data-state', 'idle');
    lbl.textContent = `v${installedVer}`;
    dot.hidden = true;
  }
}

export function renderDrawer(panel, vm = getViewModel()) {
  const en = isEn();
  const backdrop = panel.querySelector('#ta-drawer-backdrop');
  const drawer = panel.querySelector('#ta-drawer');
  if (!backdrop || !drawer) return;

  if (uiState.updateDrawerOpen) {
    const u = dataState.update;
    const info = u.info;
    const installedVer = info?.installedVersion || ENGINE_VERSION;
    const runningVer = info?.runningVersion || ENGINE_VERSION;
    const latest = info?.latest || null;
    const latestVer = latest?.version || '';
    const hasUpdate = Boolean(info?.hasUpdate && latestVer);
    const restartRequired = Boolean(info?.restartRequired || u.applyResult?.ok);
    const canSelfUpdate = info ? info.canSelfUpdate !== false : true;
    const blockReason = info?.blockReason || '';
    const installRoot = info?.installRoot || '';
    const driveLabel = info?.driveLabel || '';
    const autoCheck = info ? info.autoCheck !== false : true;
    const releaseUrl = latest?.htmlUrl || info?.releasesUrl || 'https://github.com/pumblus/agy-token-analytics/releases';
    const lastCheckedText = info?.lastCheckedAt
      ? formatLastActive(Math.floor(info.lastCheckedAt / 1000), uiState.lang)
      : en
        ? 'Never'
        : '尚未检查';

    let fallbackCmd = '';
    if (blockReason === 'git_dirty' && installRoot) {
      fallbackCmd = `git -C "${installRoot}" status`;
    } else if (installRoot) {
      fallbackCmd = `node "${installRoot}/bin/cli.mjs" --update`;
    }

    let blockText = '';
    if (blockReason === 'git_dirty') {
      blockText = en
        ? 'This install is a git checkout with local uncommitted changes. Commit/stash them before updating in place.'
        : '当前目录是包含未提交修改的 Git 仓库。为防止覆盖本地代码，请先提交/暂存修改后再更新。';
    } else if (blockReason === 'readonly') {
      blockText = en
        ? 'This plugin directory is read-only (likely managed by Antigravity or system permissions). Update via Antigravity or CLI.'
        : '当前插件目录为只读（可能由 Antigravity 托管或受系统权限限制），请通过宿主或 CLI 更新。';
    } else if (blockReason === 'missing_manifest') {
      blockText = en
        ? 'Could not locate a valid plugin.json at the detected install path.'
        : '未在检测到的安装目录中找到有效的 plugin.json，已禁用自动覆盖。';
    }

    const statusAlertHtml = restartRequired
      ? `<div class="ta-update-alert ta-update-alert--ok">` +
        `<strong>${en ? 'Update installed — restart required' : '新版本已覆盖安装，重启后生效'}</strong>` +
        `<p>${
          dataState.mode === 'standalone'
            ? en
              ? 'Refresh this page to load the new dashboard, and restart your local --serve process for backend updates.'
              : '点击下方按钮刷新页面即可载入新界面；若后端引擎有更新，请重启 --serve 进程。'
            : en
              ? 'Close and reopen this tab for the new UI. To reload the backend, go to Plugins → Installed → Token Analytics → MCP → ⋮ → Restart (or restart Antigravity).'
              : '关闭并重新打开此页即可看到新界面；若后端有更新，请在 Plugins → Installed → Token Analytics → MCP → ⋮ → Restart（或重启 Antigravity）。'
        }</p>` +
        (dataState.mode === 'standalone'
          ? `<button type="button" id="ta-update-reload-btn" class="ta-icon-btn" style="margin-top:6px">${en ? 'Reload Page' : '立即刷新页面'}</button>`
          : '') +
        `</div>`
      : blockText
        ? `<div class="ta-update-alert ta-update-alert--warn"><strong>${en ? 'In-place update paused' : '已暂停原地自动覆盖'}</strong><p>${esc(blockText)}</p>` +
          (fallbackCmd
            ? `<div class="ta-update-path-row" style="margin-top:6px"><code class="mono ta-update-code">${esc(fallbackCmd)}</code><button type="button" class="ta-icon-btn" style="height:24px;padding:0 7px;font-size:10.5px" data-copy-text="${esc(fallbackCmd)}" data-copy-msg="${en ? 'Command copied' : '已复制命令'}">${ICONS.copy}</button></div>`
            : '') +
          `</div>`
        : '';

    const errorAlertHtml = u.error
      ? `<div class="ta-update-alert ta-update-alert--err"><strong>${en ? 'Update check / install error' : '检查或更新失败'}</strong><p>${esc(u.error)}</p>` +
        `<p style="margin-top:4px;opacity:0.85">${
          en
            ? 'If you are behind a proxy (HTTP_PROXY only), copy the link below and download manually from GitHub Releases:'
            : '若处于无 TUN 代理或内网环境，可复制下方链接在浏览器打开 GitHub Releases 手动更新：'
        }</p>` +
        `<div class="ta-update-path-row" style="margin-top:6px"><code class="mono ta-update-code">${esc(releaseUrl)}</code><button type="button" class="ta-icon-btn" style="height:24px;padding:0 7px;font-size:10.5px" data-copy-text="${esc(releaseUrl)}" data-copy-msg="${en ? 'Release URL copied' : '已复制 Release 链接'}">${ICONS.copy}</button></div>` +
        `</div>`
      : '';

    const notesHtml = latest
      ? `<div class="ta-update-box">` +
        `<div class="ta-update-box-head"><span class="ta-drawer-section-title" style="margin:0">${esc(latest.name || `v${latestVer}`)}</span>` +
        `<button type="button" class="ta-icon-btn" style="height:22px;padding:0 7px;font-size:10.5px" data-copy-text="${esc(releaseUrl)}" data-copy-msg="${en ? 'Release URL copied' : '已复制 Release 链接'}">${ICONS.copy}<span>${en ? 'Copy URL' : '复制链接'}</span></button></div>` +
        (latest.body
          ? renderReleaseNotesHtml(latest.body)
          : `<p class="ta-card-desc" style="margin:6px 0 0">${en ? 'No release notes provided.' : '该版本未填写更新说明。'}</p>`) +
        `</div>`
      : info?.noRelease
        ? `<div class="ta-update-box"><p class="ta-card-desc" style="margin:0">${
            en
              ? 'No GitHub Release has been published yet. Publish a release tag (e.g. v0.2.0) to enable one-click updates.'
              : '仓库尚未发布任何 GitHub Release。发布首个 Release 标签（如 v0.2.0）后即可一键检测与更新。'
          }</p></div>`
        : '';

    const applyDisabled = u.applying || u.loading || !hasUpdate || !canSelfUpdate || restartRequired;
    const applyLabel = u.applying
      ? en
        ? 'Updating…'
        : '正在下载并覆盖…'
      : hasUpdate
        ? en
          ? `Update to v${latestVer}`
          : `立即更新至 v${latestVer}`
        : en
          ? 'Up to Date'
          : '已是最新版本';

    backdrop.hidden = false;
    drawer.hidden = false;
    drawer.innerHTML =
      `<div class="ta-drawer-head">` +
      `<div><h3 class="ta-drawer-title">${en ? 'Plugin Updates' : '插件版本与原地更新'}</h3>` +
      `<p class="ta-card-desc">${en ? 'In-place GitHub Release updater · telemetry data is never uploaded.' : '从官方 GitHub Releases 校验并原地覆盖 · 统计数据绝不上传。'}</p></div>` +
      `<button type="button" class="ta-icon-btn ta-icon-btn--square" data-close-drawer="1" aria-label="Close">${ICONS.close}</button>` +
      `</div>` +
      `<div class="ta-drawer-body">` +
      `<div class="ta-drawer-kpis">` +
      `<div class="ta-drawer-stat"><div class="ta-drawer-stat-lbl">${en ? 'Installed Version' : '当前已安装'}</div><div class="ta-drawer-stat-val tnum">v${esc(installedVer)}</div>` +
      (runningVer !== installedVer ? `<div style="font-size:10px;color:var(--ta-muted);margin-top:2px">${en ? `Running v${esc(runningVer)}` : `运行中 v${esc(runningVer)}`}</div>` : '') +
      `</div>` +
      `<div class="ta-drawer-stat"><div class="ta-drawer-stat-lbl">${en ? 'Latest Release' : '远端最新版本'}</div><div class="ta-drawer-stat-val tnum" style="color:${hasUpdate ? 'var(--ta-ember)' : 'var(--ta-sage)'}">${latestVer ? `v${esc(latestVer)}` : info?.noRelease ? (en ? 'None' : '暂无') : '--'}</div>` +
      `<div style="font-size:10px;color:var(--ta-muted);margin-top:2px">${en ? `Checked: ${esc(lastCheckedText)}` : `上次检查：${esc(lastCheckedText)}`}</div>` +
      `</div></div>` +
      statusAlertHtml +
      errorAlertHtml +
      `<div class="ta-update-box">` +
      `<div class="ta-update-box-head"><span class="ta-drawer-section-title" style="margin:0">${en ? 'Target Install Directory' : '原地覆盖目标路径（自动识别老版本）'}</span>` +
      (driveLabel ? `<span class="ta-update-drive-pill mono">${esc(driveLabel)}</span>` : '') +
      `</div>` +
      `<div class="ta-update-path-row">` +
      `<code class="mono ta-update-code">${esc(installRoot || (en ? 'Detecting…' : '正在识别…'))}</code>` +
      (installRoot ? `<button type="button" class="ta-icon-btn" style="height:24px;padding:0 7px;font-size:10.5px" data-copy-text="${esc(installRoot)}" data-copy-msg="${en ? 'Path copied' : '已复制安装路径'}">${ICONS.copy}</button>` : '') +
      `</div>` +
      `<p class="ta-card-desc" style="margin:6px 0 0">${
        en
          ? 'Updates stage on the same drive and preserve your cache DB and custom pricing in PLUGIN_DATA.'
          : '更新包会在同盘符暂存、校验 SHA-256 后原子覆盖；PLUGIN_DATA 中的缓存库与自定义单价完全保留。'
      }</p></div>` +
      notesHtml +
      `<label class="ta-update-toggle">` +
      `<input type="checkbox" id="ta-update-autocheck-cb"${autoCheck ? ' checked' : ''}>` +
      `<span>${en ? 'Auto-check GitHub Releases in background every 12h' : '每 12 小时在后台自动静默检查新版本（仅亮红点，确认后才覆盖）'}</span>` +
      `</label>` +
      `</div>` +
      `<div class="ta-drawer-foot">` +
      `<button type="button" class="ta-icon-btn" id="ta-update-check-btn"${u.loading || u.applying ? ' disabled' : ''}>${
        u.loading ? (en ? 'Checking…' : '检查中…') : en ? 'Check Now' : '立即检查'
      }</button>` +
      `<button type="button" class="ta-icon-btn ta-icon-btn--primary" id="ta-update-apply-btn"${applyDisabled ? ' disabled' : ''}>${esc(applyLabel)}</button>` +
      `</div>`;
    return;
  }

  if (uiState.pricingDrawerOpen) {
    const models = vm?.allModelNames || [];
    const overrides = dataState.payload?.pricing?.overrides || null;
    const catalog = getPricingCatalog(models, overrides);
    backdrop.hidden = false;
    drawer.hidden = false;
    drawer.innerHTML =
      `<div class="ta-drawer-head">` +
      `<div><h3 class="ta-drawer-title">${en ? 'API Pricing Rates ($ / 1M)' : '参考 API 单价 ($ / 百万 Token)'}</h3>` +
      `<p class="ta-card-desc">${en ? 'Offline reference rates. Overrides persist to local config.json.' : '仅用于离线折算参考；修改后保存至本地 config.json。'}</p></div>` +
      `<button type="button" class="ta-icon-btn ta-icon-btn--square" data-close-drawer="1" aria-label="Close">${ICONS.close}</button>` +
      `</div>` +
      `<div class="ta-drawer-body">` +
      `<table class="ta-drawer-table"><thead><tr><th>${en ? 'Model' : '模型'}</th><th class="ta-r">${en ? 'In' : '新入'}</th><th class="ta-r">${en ? 'Cache' : '缓读'}</th><th class="ta-r">${en ? 'Out' : '输出'}</th></tr></thead><tbody>` +
      catalog
        .map(
          (row) =>
            `<tr><td><div class="ta-ellipsis" style="max-width:165px;font-weight:500">${esc(row.model)}</div><div style="font-size:10px;color:var(--ta-subtle)">${row.custom ? (en ? 'Custom' : '自定义') : row.approx ? (en ? 'Approx.' : '近似折算') : en ? 'Standard' : '标准公开'}</div></td>` +
            `<td class="ta-r"><input class="ta-price-input" type="number" step="0.01" min="0" data-pm="${esc(row.model)}" data-pf="in" value="${row.in}"></td>` +
            `<td class="ta-r"><input class="ta-price-input" type="number" step="0.005" min="0" data-pm="${esc(row.model)}" data-pf="cache" value="${row.cache}"></td>` +
            `<td class="ta-r"><input class="ta-price-input" type="number" step="0.05" min="0" data-pm="${esc(row.model)}" data-pf="out" value="${row.out}"></td></tr>`
        )
        .join('') +
      `</tbody></table></div>` +
      `<div class="ta-drawer-foot">` +
      `<button type="button" class="ta-icon-btn" id="ta-reset-pricing">${en ? 'Reset Defaults' : '恢复默认'}</button>` +
      `<button type="button" class="ta-icon-btn ta-icon-btn--primary" id="ta-save-pricing">${en ? 'Save Overrides' : '保存自定义'}</button>` +
      `</div>`;
    return;
  }

  if (uiState.inspectedSessionId && vm) {
    const s = vm.baseSessions.find((x) => x.id === uiState.inspectedSessionId);
    if (!s) {
      uiState.inspectedSessionId = null;
      backdrop.hidden = true;
      drawer.hidden = true;
      return;
    }
    const rateTxt = s.cacheRate !== null ? `${(s.cacheRate * 100).toFixed(1)}%` : '--';
    const dSum = Math.max(1, s.inTok + s.cacheRead + s.outTok);
    const dInP = (s.inTok / dSum) * 100;
    const dCP = (s.cacheRead / dSum) * 100;
    const dTP = (s.thinkTok / dSum) * 100;
    const dOP = Math.max(0, 100 - dInP - dCP - dTP);
    const avgCost = s.calls > 0 ? s.costUsd / s.calls : 0;
    const avgTok = s.calls > 0 ? s.total / s.calls : 0;
    const extraDaily = Math.max(0, s.dailyBreakdown.length - 14);
    backdrop.hidden = false;
    drawer.hidden = false;
    drawer.innerHTML =
      `<div class="ta-drawer-head">` +
      `<div style="min-width:0"><h3 class="ta-drawer-title">${esc(s.title)}</h3>` +
      `<div class="ta-sess-meta" style="margin-top:5px"><span class="ta-badge mono">${esc(s.projectName)}</span><span class="ta-badge mono">${esc(s.id.slice(0, 12))}</span><button type="button" class="ta-icon-btn" style="height:22px;padding:0 6px;font-size:10.5px" data-copy-id="${esc(s.id)}">${ICONS.copy}<span>${en ? 'Copy ID' : '复制 ID'}</span></button></div></div>` +
      `<button type="button" class="ta-icon-btn ta-icon-btn--square" data-close-drawer="1" aria-label="Close">${ICONS.close}</button>` +
      `</div>` +
      `<div class="ta-drawer-body">` +
      `<div class="ta-drawer-kpis">` +
      `<div class="ta-drawer-stat"><div class="ta-drawer-stat-lbl">${en ? 'Est. API Cost' : '参考 API 估价'}</div><div class="ta-drawer-stat-val tnum">${esc(formatUsd(s.costUsd, { mode: 'exact' }))}</div><div class="ta-drawer-stat-sub tnum">${en ? `Avg ${formatUsd(avgCost, { mode: 'exact' })} / call` : `平均 ${formatUsd(avgCost, { mode: 'exact' })} / 次`}</div></div>` +
      `<div class="ta-drawer-stat"><div class="ta-drawer-stat-lbl">${en ? 'Cache Saved' : '缓存节省估价'}</div><div class="ta-drawer-stat-val tnum" style="color:var(--ta-sage)">${esc(formatUsd(s.cacheSavedUsd, { mode: 'exact' }))}</div><div class="ta-drawer-stat-sub tnum">${en ? `Avg ${formatCompactTokens(avgTok)} tok / call` : `平均 ${formatCompactTokens(avgTok)} / 次`}</div></div>` +
      `<div class="ta-drawer-stat"><div class="ta-drawer-stat-lbl">${en ? 'Cache Hit Rate' : '缓存命中率'}</div><div class="ta-drawer-stat-val tnum">${rateTxt}</div></div>` +
      `<div class="ta-drawer-stat"><div class="ta-drawer-stat-lbl">${en ? 'Calls / Equiv.' : '调用 / 等效'}</div><div class="ta-drawer-stat-val tnum">${s.calls} · ${formatCompactTokens(s.weighted)}</div></div>` +
      `</div>` +
      `<div><div class="ta-drawer-section-title">${en ? 'Token Breakdown' : '消耗构成'}</div>` +
      `<div class="ta-bar-track"><div class="ta-seg-in" style="width:${dInP.toFixed(1)}%"></div><div class="ta-seg-cache" style="width:${dCP.toFixed(1)}%"></div><div class="ta-seg-think" style="width:${dTP.toFixed(1)}%"></div><div class="ta-seg-out" style="width:${dOP.toFixed(1)}%"></div></div>` +
      `<div class="ta-legend" style="margin-top:6px;font-size:10.5px">` +
      `<span class="ta-legend-item"><span class="ta-swatch ta-seg-in"></span>${en ? 'In' : '新入'} ${formatCompactTokens(s.inTok)}</span>` +
      `<span class="ta-legend-item"><span class="ta-swatch ta-seg-cache"></span>${en ? 'Cache' : '缓读'} ${formatCompactTokens(s.cacheRead)}</span>` +
      `<span class="ta-legend-item"><span class="ta-swatch ta-seg-think"></span>${en ? 'Think' : '思考'} ${formatCompactTokens(s.thinkTok)}</span>` +
      `<span class="ta-legend-item"><span class="ta-swatch ta-seg-out"></span>${en ? 'Out' : '输出'} ${formatCompactTokens(Math.max(0, s.outTok - s.thinkTok))}</span>` +
      `</div></div>` +
      `<div><h4 class="ta-drawer-section-title">${en ? 'By Model' : '模型构成'}</h4>` +
      `<table class="ta-drawer-table"><thead><tr><th>${en ? 'Model' : '模型'}</th><th class="ta-r">${en ? 'Calls' : '次'}</th><th class="ta-r">${en ? 'Equiv.' : '等效'}</th><th class="ta-r">${en ? 'API $' : '估价'}</th></tr></thead><tbody>` +
      s.modelBreakdown
        .map(
          (m) =>
            `<tr><td class="ta-ellipsis" style="max-width:190px">${esc(m.model)}</td><td class="ta-r tnum">${m.calls}</td><td class="ta-r tnum">${formatCompactTokens(m.weighted)}</td><td class="ta-r tnum">${esc(formatUsd(m.costUsd, { mode: 'pill' }))}</td></tr>`
        )
        .join('') +
      `</tbody></table></div>` +
      (s.children.length > 0
        ? `<div><h4 class="ta-drawer-section-title">${en ? `Subagents & /btw (${s.children.length})` : `子 Agent 与支线 (${s.children.length})`}</h4>` +
          `<table class="ta-drawer-table"><thead><tr><th>${en ? 'Child' : '轨迹'}</th><th class="ta-r">${en ? 'Calls' : '次'}</th><th class="ta-r">${en ? 'Cache' : '缓存'}</th><th class="ta-r">${en ? 'API $' : '估价'}</th></tr></thead><tbody>` +
          s.children
            .map(
              (c) =>
                `<tr><td><span class="mono" style="color:var(--ta-subtle);font-size:10px">[${esc(c.agentName)}]</span> ${esc(c.title.slice(0, 32))}</td><td class="ta-r tnum">${c.calls}</td><td class="ta-r tnum">${c.cacheRate !== null ? `${Math.round(c.cacheRate * 100)}%` : '--'}</td><td class="ta-r tnum">${esc(formatUsd(c.costUsd, { mode: 'pill' }))}</td></tr>`
            )
            .join('') +
          `</tbody></table></div>`
        : '') +
      `<div><h4 class="ta-drawer-section-title">${en ? 'Daily Activity' : '逐日分布'}</h4>` +
      `<table class="ta-drawer-table"><thead><tr><th>${en ? 'Date' : '日期'}</th><th class="ta-r">${en ? 'Calls' : '次'}</th><th class="ta-r">${en ? 'Total' : '总 Token'}</th><th class="ta-r">${en ? 'API $' : '估价'}</th></tr></thead><tbody>` +
      s.dailyBreakdown
        .slice(0, 14)
        .map(
          (d) =>
            `<tr><td class="mono">${esc(d.date)}</td><td class="ta-r tnum">${d.calls}</td><td class="ta-r tnum">${formatCompactTokens(d.total)}</td><td class="ta-r tnum">${esc(formatUsd(d.costUsd, { mode: 'pill' }))}</td></tr>`
        )
        .join('') +
      `</tbody></table>` +
      (extraDaily > 0 ? `<div class="ta-drawer-more tnum">${en ? `+${extraDaily} earlier active days` : `另有更早的 ${extraDaily} 天活跃记录`}</div>` : '') +
      `</div>` +
      `</div>`;
    return;
  }

  backdrop.hidden = true;
  drawer.hidden = true;
  drawer.innerHTML = '';
}

export function renderAll() {
  const panel = document.getElementById('ta-app');
  if (!panel) return;
  const en = isEn();
  ensureSkeleton(panel);
  syncControls(panel);

  const pill = panel.querySelector('#ta-status-pill');
  const pillTxt = panel.querySelector('#ta-status-text');
  const st = dataState.payload?.stats || dataState.summary?.stats;
  const elapsed = dataState.payload?.elapsedMs ?? dataState.summary?.elapsedMs;
  if (pill && pillTxt) {
    if (dataState.error) {
      pill.setAttribute('data-state', 'error');
      pillTxt.textContent = en ? 'Error' : '异常';
    } else if (dataState.loading) {
      pill.setAttribute('data-state', 'loading');
      pillTxt.textContent = st ? `${st.scannedDbs} DBs · …` : en ? 'Scanning…' : '扫描中…';
    } else if (st) {
      pill.setAttribute('data-state', 'ok');
      pillTxt.textContent = `${st.scannedDbs} DBs · ${st.totalCalls.toLocaleString('en-US')} ${en ? 'calls' : '次'} · ${elapsed}ms`;
    }
  }

  const banner = panel.querySelector('#ta-banner');
  if (banner) {
    if (dataState.error) {
      banner.hidden = false;
      banner.setAttribute('data-kind', 'error');
      banner.textContent = dataState.error;
    } else {
      banner.hidden = true;
    }
  }

  const vm = getViewModel();
  renderFilterBar(panel);
  renderKpis(panel, vm);
  renderDaily(panel, vm);
  renderModels(panel, vm);
  renderScenarios(panel, vm);
  renderExplorer(panel, vm);
  renderUpdateButton(panel);
  renderDrawer(panel, vm);
}

export function buildTooltipHtml(kind, key, vm) {
  const en = isEn();
  if (!vm) return '';
  if (kind === 'date') {
    const d = vm.heatmap.days.find((x) => x.date === key) || vm.trendDays.find((x) => x.date === key);
    if (!d) return '';
    const cr = d.inTok + d.cacheRead > 0 ? `${((d.cacheRead / (d.inTok + d.cacheRead)) * 100).toFixed(1)}%` : '--';
    return (
      `<div class="ta-tt-hdr mono"><span>${esc(d.date)}</span><span style="color:var(--ta-ember)">${esc(fmtMetricVal(d, uiState.metric))}</span></div>` +
      (d.calls > 0
        ? `<div class="ta-tt-row"><span>${en ? 'Est. API Cost' : '参考 API 价'}</span><strong class="tnum">${esc(formatUsd(d.costUsd, { mode: 'exact' }))}</strong></div>` +
          `<div class="ta-tt-row"><span>${en ? 'Cache Saved' : '缓存节省'}</span><strong class="tnum" style="color:var(--ta-sage)">${esc(formatUsd(d.cacheSavedUsd, { mode: 'exact' }))}</strong></div>` +
          `<div class="ta-tt-row"><span>${en ? 'In / Cache / Out' : '新入 / 缓读 / 输出'}</span><strong class="tnum">${formatCompactTokens(d.inTok)} / ${formatCompactTokens(d.cacheRead)} / ${formatCompactTokens(d.outTok)}</strong></div>` +
          `<div class="ta-tt-row"><span>${en ? 'Calls / Cache Hit' : '调用 / 命中率'}</span><strong class="tnum">${d.calls} · ${cr}</strong></div>` +
          (d.topProject ? `<div class="ta-tt-note">${en ? 'Top project: ' : '主力项目：'}<strong>${esc(d.topProject)}</strong></div>` : '')
        : `<div class="ta-tt-row"><span>${en ? 'No calls recorded' : '当日无调用记录'}</span></div>`)
    );
  }
  if (kind === 'hour') {
    const b = vm.hourlyBins[Number(key)];
    if (!b) return '';
    return (
      `<div class="ta-tt-hdr mono"><span>${String(b.hour).padStart(2, '0')}:00 – ${String(b.hour).padStart(2, '0')}:59</span></div>` +
      `<div class="ta-tt-row"><span>${en ? 'Calls' : '调用次数'}</span><strong class="tnum">${b.calls.toLocaleString('en-US')}</strong></div>` +
      `<div class="ta-tt-row"><span>${en ? 'Equiv. Cost' : '等效成本'}</span><strong class="tnum">${formatCompactTokens(b.weighted)}</strong></div>` +
      `<div class="ta-tt-row"><span>${en ? 'Total Tokens' : '总 Token'}</span><strong class="tnum">${formatCompactTokens(b.total)}</strong></div>`
    );
  }
  if (kind === 'kpi-cost' || kind === 'model') {
    const obj = kind === 'kpi-cost' ? vm.kpi : vm.models.find((x) => x.key === key);
    if (!obj) return '';
    const isModel = kind === 'model' && uiState.modelGroup === 'model';
    const rate = isModel ? resolveRate(obj.key, obj.pool) : null;
    return (
      `<div class="ta-tt-hdr"><span>${esc(kind === 'kpi-cost' ? (en ? 'Est. Public API Cost' : '参考 API 估价明细') : obj.key)}</span><strong class="tnum">${esc(formatUsd(obj.costUsd, { mode: 'exact' }))}</strong></div>` +
      `<div class="ta-tt-row"><span>${en ? 'Uncached In' : '新输入'} (${formatCompactTokens(obj.inTok)})</span><strong class="tnum">${esc(formatUsd(obj.inCostUsd, { mode: 'exact' }))}</strong></div>` +
      `<div class="ta-tt-row"><span>${en ? 'Cache Read' : '缓存读取'} (${formatCompactTokens(obj.cacheRead)})</span><strong class="tnum">${esc(formatUsd(obj.cacheCostUsd, { mode: 'exact' }))}</strong></div>` +
      `<div class="ta-tt-row"><span>${en ? 'Output (+Think)' : '输出含思考'} (${formatCompactTokens(obj.outTok)})</span><strong class="tnum">${esc(formatUsd(obj.outCostUsd, { mode: 'exact' }))}</strong></div>` +
      `<div class="ta-tt-row"><span>${en ? 'Cache Saved' : '缓存节省'}</span><strong class="tnum" style="color:var(--ta-sage)">${esc(formatUsd(obj.cacheSavedUsd, { mode: 'exact' }))}</strong></div>` +
      (rate ? `<div class="ta-tt-note mono">$/1M: ${rate.in} / ${rate.cache} / ${rate.out}${rate.custom ? ' (custom)' : rate.approx ? ' (approx)' : ''}</div>` : `<div class="ta-tt-note">${en ? 'Offline reference estimate only.' : '按公开 API 费率离线折算，仅供参考。'}</div>`)
    );
  }
  if (kind === 'metric') {
    const info = en
      ? {
          weighted: ['Equiv. Cost', 'In × 1 + Cache × 0.1 + Out × 6'],
          cost: ['Est. API $', 'Offline public API rate estimate'],
          total: ['Total Tokens', 'In + Cache Read + Out (incl. Think)'],
          billable: ['Net New', 'Uncached In + Out (excludes cache)'],
          calls: ['API Calls', 'Total inference requests']
        }
      : {
          weighted: ['等效成本', '新输入 × 1 + 缓存 × 0.1 + 输出 × 6'],
          cost: ['参考 API 估价', '按官方公开 API 单价离线估算'],
          total: ['总 Token 数', '新输入 + 缓存读取 + 输出（含思考）'],
          billable: ['净增消耗', '剔除缓存命中后的新输入与输出'],
          calls: ['调用次数', '大模型实际推理请求轮数']
        };
    const [t, f] = info[key] || info.weighted;
    return `<div class="ta-tt-hdr"><span>${esc(t)}</span></div><div class="ta-tt-row"><span>${esc(f)}</span></div>`;
  }
  return '';
}
