/**
 * Entry point for agy-token-analytics UI.
 * Works identically inside Antigravity MCP App iframe (@modelcontextprotocol/ext-apps)
 * AND standalone browser mode served by `agy-token-analytics --serve`.
 */

import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { formatCompactTokens, formatUsd } from '../shared/format.mjs';
import { ENGINE_VERSION } from '../shared/pricing.mjs';
import { decodeWirePayload } from '../shared/wire.mjs';
import {
  VALID_RANGES,
  dataState,
  getMetricVal,
  getViewModel,
  invalidateViewModel,
  isEn,
  saveUiPrefs,
  syncPricingEntries,
  uiState
} from './state.js';
import {
  buildTooltipHtml,
  renderAll,
  renderDrawer,
  renderExplorer,
  renderUpdateButton,
  showToast
} from './render.js';

const APP_INFO = { name: 'agy-token-analytics', version: ENGINE_VERSION };
const isStandaloneBrowser = (() => {
  try {
    return window.parent === window;
  } catch {
    return false;
  }
})();
dataState.mode = isStandaloneBrowser ? 'standalone' : 'mcp';

let app = null;
let initialFetchStarted = false;
let autoUpdateScheduled = false;
let lastFetchedChannel = '';
let searchTimer = null;

function ensureTooltipEl() {
  let el = document.getElementById('ta-tooltip');
  if (!el) {
    el = document.createElement('div');
    el.id = 'ta-tooltip';
    document.body.appendChild(el);
  }
  return el;
}

function hideTooltip() {
  const el = document.getElementById('ta-tooltip');
  if (el && el.style.display !== 'none') el.style.display = 'none';
}

function showTooltipAt(html, cx, cy) {
  if (!html) return hideTooltip();
  const el = ensureTooltipEl();
  el.innerHTML = html;
  el.style.display = 'block';
  const tw = el.offsetWidth || 220;
  const th = el.offsetHeight || 100;
  const pad = 10;
  let x = cx + 14;
  let y = cy + 16;
  if (x + tw + pad > window.innerWidth) x = Math.max(pad, cx - tw - 12);
  if (y + th + pad > window.innerHeight) y = Math.max(pad, cy - th - 12);
  el.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
}

function triggerDownload(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function handleExport(kind) {
  const vm = getViewModel();
  if (!vm) return;
  const en = isEn();
  uiState.exportMenuOpen = false;
  if (kind === 'md') {
    const lines = [
      `# Token Analytics (${uiState.rangeDays >= 365 ? 'All' : `${uiState.rangeDays}d`}, ${uiState.scope})`,
      '',
      `- Calls: ${vm.kpi.calls.toLocaleString('en-US')}`,
      `- Total Tokens: ${formatCompactTokens(vm.kpi.total)}`,
      `- Equiv. Cost: ${formatCompactTokens(vm.kpi.weighted)}`,
      `- Est. API Cost: ${formatUsd(vm.kpi.costUsd, { mode: 'exact' })}`,
      `- Cache Saved: ${formatUsd(vm.kpi.cacheSavedUsd, { mode: 'exact' })}`,
      `- Cache Hit: ${vm.kpi.cacheRate !== null ? `${(vm.kpi.cacheRate * 100).toFixed(1)}%` : '--'}`,
      '',
      '| Model | Calls | Cache % | Equiv. | Est. API |',
      '| :--- | ---: | ---: | ---: | ---: |',
      ...vm.models.map(
        (m) =>
          `| ${m.key} | ${m.calls} | ${m.cacheRate !== null ? `${(m.cacheRate * 100).toFixed(1)}%` : '--'} | ${formatCompactTokens(m.weighted)} | ${formatUsd(m.costUsd, { mode: 'pill' })} |`
      )
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      showToast(en ? 'Markdown copied to clipboard' : '已复制 Markdown 摘要');
    } catch {
      triggerDownload('token-analytics.md', lines.join('\n'), 'text/markdown;charset=utf-8');
      showToast(en ? 'Downloaded token-analytics.md' : '已下载 token-analytics.md');
    }
  } else if (kind === 'csv') {
    const rows = [
      'id,title,project,source,model,calls,in_tok,cache_read,out_tok,think_tok,weighted,cost_usd,cache_saved_usd',
      ...vm.sessions.map((s) =>
        [
          s.id,
          `"${String(s.title || '').replace(/"/g, '""')}"`,
          `"${String(s.projectName || '').replace(/"/g, '""')}"`,
          s.source,
          `"${String(s.primaryModel || '').replace(/"/g, '""')}"`,
          s.calls,
          s.inTok,
          s.cacheRead,
          s.outTok,
          s.thinkTok,
          s.weighted,
          s.costUsd.toFixed(4),
          s.cacheSavedUsd.toFixed(4)
        ].join(',')
      )
    ];
    triggerDownload('token-analytics-sessions.csv', rows.join('\n'), 'text/csv;charset=utf-8');
    showToast(en ? 'Downloaded CSV' : '已下载 CSV 文件');
  } else if (kind === 'json') {
    const body = JSON.stringify({ kpi: vm.kpi, models: vm.models, scenarios: vm.scenarios, sessions: vm.sessions.map(({ _searchHay, ...rest }) => rest) }, null, 2);
    triggerDownload('token-analytics.json', body, 'application/json;charset=utf-8');
    showToast(en ? 'Downloaded JSON' : '已下载 JSON 文件');
  }
  renderAll();
}

async function fetchData(force = false) {
  if (dataState.loading && !force) return;
  dataState.loading = true;
  dataState.error = null;
  renderAll();
  try {
    let rawPayload;
    const ifNone = force !== 'hard' && dataState.rev && lastFetchedChannel === uiState.channel ? dataState.rev : '';
    if (isStandaloneBrowser) {
      const qs = new URLSearchParams({
        days: '365',
        channel: uiState.channel
      });
      if (force) qs.set('force', force === 'hard' ? 'hard' : '1');
      if (ifNone) qs.set('ifNoneMatchRev', ifNone);
      const res = await fetch(`/api/usage?${qs.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      rawPayload = await res.json();
    } else {
      if (!dataState.connected || !app) return;
      const res = await app.callServerTool({
        name: 'query_usage',
        arguments: {
          days: 365,
          force,
          channel: uiState.channel,
          ifNoneMatchRev: ifNone || undefined,
          format: 'wire'
        }
      });
      if (res?.isError) {
        throw new Error(res?.content?.[0]?.text || 'Failed to query analytics');
      }
      rawPayload = res?.structuredContent;
    }

    if (rawPayload?.unchanged && dataState.payload) {
      dataState.payload.elapsedMs = rawPayload.elapsedMs;
      dataState.payload.stats = rawPayload.stats;
      dataState.fetchedAt = Date.now();
      return;
    }

    const decoded = rawPayload?.wireVersion === 2 ? decodeWirePayload(rawPayload) : rawPayload;
    if (!decoded || !Array.isArray(decoded.facts)) {
      throw new Error(isEn() ? 'Invalid analytics payload' : '返回的统计数据无效');
    }
    dataState.payload = decoded;
    dataState.rev = decoded.rev || '';
    dataState.fetchedAt = Date.now();
    lastFetchedChannel = uiState.channel;
    syncPricingEntries();
    invalidateViewModel();

    const sc = decoded.stats?.storeCounts;
    const hasCli = Boolean(decoded.stats?.hasCliStore || (sc && sc.cli > 0));
    if (!hasCli && uiState.scope !== 'all') uiState.scope = 'all';
  } catch (err) {
    dataState.error = String(err?.message || err);
  } finally {
    dataState.loading = false;
    renderAll();
    scheduleAutoUpdateCheck();
  }
}

async function callUpdateApi(payload) {
  const action = String(payload?.action || 'status');
  if (isStandaloneBrowser) {
    if (action === 'status' || action === 'check') {
      const qs = new URLSearchParams({ action });
      if (payload?.force) qs.set('force', '1');
      if (payload?.auto) qs.set('auto', '1');
      const res = await fetch(`/api/update?${qs.toString()}`, { cache: 'no-store' });
      return res.json();
    }
    const res = await fetch('/api/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return res.json();
  }
  if (!app || !dataState.connected) return null;
  const res = await app.callServerTool({
    name: 'manage_update',
    arguments: payload
  });
  if (res?.structuredContent && typeof res.structuredContent === 'object') {
    return res.structuredContent;
  }
  if (res?.isError) {
    return { ok: false, error: res?.content?.[0]?.text || 'Update action failed' };
  }
  return null;
}

function syncUpdateUi() {
  const panel = document.getElementById('ta-app');
  if (!panel) return;
  renderUpdateButton(panel);
  if (uiState.updateDrawerOpen) renderDrawer(panel);
}

async function loadUpdateStatus({ check = false, force = false, auto = false } = {}) {
  if (dataState.update.loading && !force) return;
  if (!auto) {
    dataState.update.loading = true;
    dataState.update.error = null;
    syncUpdateUi();
  }
  try {
    const res = await callUpdateApi({
      action: check ? 'check' : 'status',
      ...(check ? { force: Boolean(force), auto: Boolean(auto) } : {})
    });
    if (!res) return;
    if (check) dataState.update.checkedOnce = true;
    dataState.update.info = res;
    if (res.ok === false) {
      dataState.update.error = res.error || null;
      if (!auto && res.error) showToast(res.error);
    } else {
      dataState.update.error = null;
    }
  } catch (err) {
    const msg = String(err?.message || err);
    if (!auto) {
      dataState.update.error = msg;
      showToast(msg);
    }
  } finally {
    if (!auto) dataState.update.loading = false;
    syncUpdateUi();
  }
}

function scheduleAutoUpdateCheck() {
  if (autoUpdateScheduled) return;
  autoUpdateScheduled = true;
  setTimeout(() => {
    void loadUpdateStatus({ check: true, auto: true });
  }, 650);
}

async function applyPluginUpdate() {
  const en = isEn();
  if (dataState.update.applying) return;
  dataState.update.applying = true;
  dataState.update.error = null;
  dataState.update.applyResult = null;
  syncUpdateUi();
  try {
    const expectedVersion = dataState.update.info?.latest?.version || '';
    const res = await callUpdateApi({
      action: 'apply',
      ...(expectedVersion ? { expectedVersion } : {})
    });
    if (!res) throw new Error(en ? 'Update service unavailable' : '更新服务不可用');
    if (res.status) dataState.update.info = res.status;
    dataState.update.applyResult = res;
    if (res.ok) {
      showToast(
        en
          ? `Updated to v${res.toVersion} — restart to apply`
          : `已更新至 v${res.toVersion}，重启后生效`
      );
    } else {
      dataState.update.error = res.error || (en ? 'Update failed' : '更新失败');
      showToast(dataState.update.error);
    }
  } catch (err) {
    dataState.update.error = String(err?.message || err);
    showToast(dataState.update.error);
  } finally {
    dataState.update.applying = false;
    syncUpdateUi();
  }
}

async function toggleAutoCheck(enabled) {
  const en = isEn();
  try {
    const res = await callUpdateApi({ action: 'set_prefs', autoCheck: Boolean(enabled) });
    if (res) dataState.update.info = res;
    showToast(
      enabled
        ? en
          ? 'Auto-check enabled (every 12h)'
          : '已开启后台自动检查（每 12 小时）'
        : en
          ? 'Auto-check disabled'
          : '已关闭自动检查更新'
    );
  } catch (err) {
    showToast(String(err?.message || err));
  }
  syncUpdateUi();
}

async function savePricingOverrides(overrides) {
  const en = isEn();
  try {
    if (isStandaloneBrowser) {
      const res = await fetch('/api/pricing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ overrides })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } else if (app && dataState.connected) {
      const res = await app.callServerTool({
        name: 'save_pricing',
        arguments: { overrides }
      });
      if (res?.isError) throw new Error(res?.content?.[0]?.text || 'Save failed');
    }
    uiState.pricingDrawerOpen = false;
    showToast(en ? 'Pricing saved — recalculating…' : '单价已保存，正在重算…');
    await fetchData(true);
  } catch (err) {
    showToast(String(err?.message || err));
  }
}

function bindEvents() {
  const panel = document.getElementById('ta-app');
  if (!panel || panel.dataset.bound === '1') return;
  panel.dataset.bound = '1';

  panel.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;

    // Close export menu when clicking outside
    if (uiState.exportMenuOpen && !t.closest('.ta-export-wrap')) {
      uiState.exportMenuOpen = false;
      const m = panel.querySelector('#ta-export-menu');
      if (m) m.hidden = true;
    }

    if (t.closest('#ta-drawer-backdrop') || t.closest('[data-close-drawer]')) {
      uiState.inspectedSessionId = null;
      uiState.pricingDrawerOpen = false;
      uiState.updateDrawerOpen = false;
      return renderDrawer(panel);
    }

    const copyTextBtn = t.closest('[data-copy-text]');
    if (copyTextBtn) {
      const txt = copyTextBtn.getAttribute('data-copy-text');
      const msg = copyTextBtn.getAttribute('data-copy-msg') || (isEn() ? 'Copied' : '已复制');
      if (txt && navigator.clipboard) {
        navigator.clipboard.writeText(txt).then(() => showToast(msg)).catch(() => {});
      }
      return;
    }

    const copyBtn = t.closest('[data-copy-id]');
    if (copyBtn) {
      const id = copyBtn.getAttribute('data-copy-id');
      if (id && navigator.clipboard) {
        navigator.clipboard.writeText(id).then(() => showToast(isEn() ? 'Session ID copied' : '已复制会话 ID')).catch(() => {});
      }
      return;
    }

    if (t.closest('#ta-save-pricing')) {
      const overrides = {};
      panel.querySelectorAll('.ta-price-input').forEach((inp) => {
        const model = inp.getAttribute('data-pm');
        const field = inp.getAttribute('data-pf');
        if (!model || !field) return;
        const val = Number(inp.value);
        if (!Number.isFinite(val) || val < 0) return;
        if (!overrides[model]) overrides[model] = {};
        overrides[model][field] = val;
      });
      void savePricingOverrides(overrides);
      return;
    }

    if (t.closest('#ta-reset-pricing')) {
      void savePricingOverrides({});
      return;
    }

    if (t.closest('#ta-pricing-btn')) {
      uiState.pricingDrawerOpen = !uiState.pricingDrawerOpen;
      uiState.updateDrawerOpen = false;
      uiState.inspectedSessionId = null;
      return renderDrawer(panel);
    }

    if (t.closest('#ta-update-btn')) {
      uiState.updateDrawerOpen = !uiState.updateDrawerOpen;
      uiState.pricingDrawerOpen = false;
      uiState.inspectedSessionId = null;
      renderDrawer(panel);
      if (uiState.updateDrawerOpen && !dataState.update.info && !dataState.update.loading) {
        void loadUpdateStatus({ check: false });
      }
      return;
    }

    if (t.closest('#ta-update-check-btn')) {
      void loadUpdateStatus({ check: true, force: true });
      return;
    }

    if (t.closest('#ta-update-apply-btn')) {
      void applyPluginUpdate();
      return;
    }

    if (t.closest('#ta-update-reload-btn')) {
      window.location.reload();
      return;
    }

    if (t.closest('#ta-export-btn')) {
      uiState.exportMenuOpen = !uiState.exportMenuOpen;
      const m = panel.querySelector('#ta-export-menu');
      if (m) m.hidden = !uiState.exportMenuOpen;
      return;
    }

    const expItem = t.closest('[data-export]');
    if (expItem) {
      void handleExport(expItem.getAttribute('data-export'));
      return;
    }

    if (t.closest('#ta-theme-btn')) {
      const cur = document.documentElement.getAttribute('data-theme');
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      uiState.themeOverride = next;
      return renderAll();
    }

    if (t.closest('#ta-refresh-btn')) {
      void fetchData(e.shiftKey ? 'hard' : true);
      return;
    }

    if (t.closest('#ta-clear-all') || t.closest('#ta-empty-clear-btn')) {
      uiState.scope = 'all';
      uiState.selectedDates.clear();
      uiState.lastClickedDate = null;
      uiState.selectedProject = 'ALL';
      uiState.selectedModel = null;
      uiState.selectedScenario = null;
      uiState.search = '';
      uiState.onlyLowCache = false;
      uiState.sessionLimit = 100;
      return renderAll();
    }

    if (t.closest('[data-jump-lowcache]')) {
      uiState.onlyLowCache = true;
      uiState.sort = 'lowCache';
      uiState.explorerMode = 'sessions';
      renderAll();
      panel.querySelector('#ta-sessions-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const clrBtn = t.closest('[data-clear-filter]');
    if (clrBtn) {
      const k = clrBtn.getAttribute('data-clear-filter');
      if (k === 'scope') uiState.scope = 'all';
      else if (k === 'date') {
        const dt = clrBtn.getAttribute('data-clear-date');
        if (dt) uiState.selectedDates.delete(dt);
        else uiState.selectedDates.clear();
      } else if (k === 'dates') uiState.selectedDates.clear();
      else if (k === 'project') uiState.selectedProject = 'ALL';
      else if (k === 'model') uiState.selectedModel = null;
      else if (k === 'scenario') uiState.selectedScenario = null;
      return renderAll();
    }

    const subToggle = t.closest('[data-toggle-sub]');
    if (subToggle) {
      e.stopPropagation();
      const id = subToggle.getAttribute('data-toggle-sub');
      if (uiState.expandedIds.has(id)) uiState.expandedIds.delete(id);
      else uiState.expandedIds.add(id);
      return renderExplorer(panel);
    }

    const inspRow = t.closest('[data-inspect-session]');
    if (inspRow) {
      uiState.inspectedSessionId = inspRow.getAttribute('data-inspect-session');
      uiState.pricingDrawerOpen = false;
      uiState.updateDrawerOpen = false;
      return renderDrawer(panel);
    }

    const langBtn = t.closest('[data-lang]');
    if (langBtn) {
      uiState.lang = langBtn.getAttribute('data-lang') === 'en' ? 'en' : 'zh';
      uiState.userOverrodeLang = true;
      saveUiPrefs();
      document.documentElement.lang = uiState.lang === 'en' ? 'en' : 'zh-CN';
      panel.dataset.skeletonReady = '0';
      return renderAll();
    }

    const scopeBtn = t.closest('[data-scope]');
    if (scopeBtn) {
      uiState.scope = scopeBtn.getAttribute('data-scope') || 'all';
      uiState.sessionLimit = 100;
      return renderAll();
    }

    const metricBtn = t.closest('[data-metric]');
    if (metricBtn) {
      uiState.metric = metricBtn.getAttribute('data-metric') || 'weighted';
      saveUiPrefs();
      return renderAll();
    }

    const rangeBtn = t.closest('[data-range]');
    if (rangeBtn) {
      uiState.rangeDays = Number(rangeBtn.getAttribute('data-range') || 30);
      uiState.selectedDates.clear();
      uiState.lastClickedDate = null;
      uiState.sessionLimit = 100;
      saveUiPrefs();
      return renderAll();
    }

    const dmodeBtn = t.closest('[data-dmode]');
    if (dmodeBtn) {
      uiState.dailyMode = dmodeBtn.getAttribute('data-dmode') || 'trend';
      saveUiPrefs();
      return renderAll();
    }

    const mgBtn = t.closest('[data-mg]');
    if (mgBtn) {
      uiState.modelGroup = mgBtn.getAttribute('data-mg') || 'model';
      uiState.selectedModel = null;
      return renderAll();
    }

    if (t.closest('[data-toggle-all-models]')) {
      uiState.showAllModels = !uiState.showAllModels;
      return renderAll();
    }

    if (t.closest('[data-more-sessions]')) {
      uiState.sessionLimit = (uiState.sessionLimit || 100) + 100;
      return renderExplorer(panel);
    }

    const emodeBtn = t.closest('[data-emode]');
    if (emodeBtn) {
      uiState.explorerMode = emodeBtn.getAttribute('data-emode') || 'sessions';
      return renderAll();
    }

    const dateEl = t.closest('[data-hm-date], [data-bar-date]');
    if (dateEl) {
      hideTooltip();
      const dt = dateEl.getAttribute('data-hm-date') || dateEl.getAttribute('data-bar-date');
      if (dt) {
        if (e.shiftKey && uiState.lastClickedDate && /^\d{4}-\d{2}-\d{2}$/.test(uiState.lastClickedDate)) {
          const a = uiState.lastClickedDate < dt ? uiState.lastClickedDate : dt;
          const b = uiState.lastClickedDate < dt ? dt : uiState.lastClickedDate;
          const cur = new Date(`${a}T00:00:00`);
          const end = new Date(`${b}T00:00:00`);
          let guard = 0;
          while (cur.getTime() <= end.getTime() && guard < 400) {
            guard += 1;
            const ds = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
            uiState.selectedDates.add(ds);
            cur.setDate(cur.getDate() + 1);
          }
        } else if (uiState.selectedDates.has(dt)) {
          uiState.selectedDates.delete(dt);
        } else {
          uiState.selectedDates.add(dt);
        }
        uiState.lastClickedDate = dt;
        uiState.sessionLimit = 100;
      }
      return renderAll();
    }

    const modelEl = t.closest('[data-model-key]');
    if (modelEl) {
      const k = modelEl.getAttribute('data-model-key');
      uiState.selectedModel = uiState.selectedModel === k ? null : k;
      return renderAll();
    }

    const scenEl = t.closest('[data-scen-key]');
    if (scenEl) {
      const k = scenEl.getAttribute('data-scen-key');
      uiState.selectedScenario = uiState.selectedScenario === k ? null : k;
      return renderAll();
    }

    const projEl = t.closest('[data-proj-key]');
    if (projEl) {
      uiState.selectedProject = projEl.getAttribute('data-proj-key') || 'ALL';
      return renderAll();
    }

    const projCard = t.closest('[data-proj-card]');
    if (projCard) {
      uiState.selectedProject = projCard.getAttribute('data-proj-card') || 'ALL';
      uiState.explorerMode = 'sessions';
      return renderAll();
    }
  });

  panel.addEventListener('input', (e) => {
    const t = e.target;
    if (t instanceof HTMLInputElement && t.id === 'ta-search') {
      uiState.search = t.value || '';
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => renderExplorer(panel), 60);
    }
  });

  panel.addEventListener('change', (e) => {
    const t = e.target;
    if (t instanceof HTMLSelectElement && t.id === 'ta-sort') {
      uiState.sort = t.value || 'metric';
      renderExplorer(panel);
    } else if (t instanceof HTMLInputElement && t.id === 'ta-lowcache-cb') {
      uiState.onlyLowCache = Boolean(t.checked);
      renderExplorer(panel);
    } else if (t instanceof HTMLInputElement && t.id === 'ta-update-autocheck-cb') {
      void toggleAutoCheck(Boolean(t.checked));
    }
  });

  // Delegated rich hover tooltips
  const handleHover = (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return hideTooltip();
    const vm = getViewModel();
    const dateEl = t.closest('[data-tip-date]');
    if (dateEl) return showTooltipAt(buildTooltipHtml('date', dateEl.getAttribute('data-tip-date'), vm), e.clientX, e.clientY);
    const hrEl = t.closest('[data-tip-hour]');
    if (hrEl) return showTooltipAt(buildTooltipHtml('hour', hrEl.getAttribute('data-tip-hour'), vm), e.clientX, e.clientY);
    const mCostEl = t.closest('[data-tip-model]');
    if (mCostEl) return showTooltipAt(buildTooltipHtml('model', mCostEl.getAttribute('data-tip-model'), vm), e.clientX, e.clientY);
    if (t.closest('[data-tip-kpi-cost]')) return showTooltipAt(buildTooltipHtml('kpi-cost', '', vm), e.clientX, e.clientY);
    const metEl = t.closest('[data-tip-metric]');
    if (metEl) return showTooltipAt(buildTooltipHtml('metric', metEl.getAttribute('data-tip-metric'), vm), e.clientX, e.clientY);
    hideTooltip();
  };

  panel.addEventListener('pointermove', handleHover, { passive: true });
  panel.addEventListener('pointerleave', hideTooltip);
  window.addEventListener('scroll', hideTooltip, { capture: true, passive: true });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hideTooltip();
      if (uiState.exportMenuOpen) {
        uiState.exportMenuOpen = false;
        const m = panel.querySelector('#ta-export-menu');
        if (m) m.hidden = true;
      } else if (uiState.inspectedSessionId || uiState.pricingDrawerOpen || uiState.updateDrawerOpen) {
        uiState.inspectedSessionId = null;
        uiState.pricingDrawerOpen = false;
        uiState.updateDrawerOpen = false;
        renderDrawer(panel);
      }
      return;
    }
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')) return;
    if (e.key === '/') {
      e.preventDefault();
      panel.querySelector('#ta-search')?.focus();
    } else if (e.key === 'r' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      void fetchData(true);
    }
  });
}

function applyHostContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (!uiState.userOverrodeLang && typeof ctx.locale === 'string' && ctx.locale.trim()) {
    const nextLang = /^zh\b/i.test(ctx.locale.trim()) ? 'zh' : 'en';
    if (nextLang !== uiState.lang) {
      uiState.lang = nextLang;
      document.documentElement.lang = nextLang === 'en' ? 'en' : 'zh-CN';
      const panel = document.getElementById('ta-app');
      if (panel) panel.dataset.skeletonReady = '0';
      renderAll();
    }
  }
}

function applyToolInputArgs(args) {
  if (!args || typeof args !== 'object') return false;
  let channelChanged = false;
  if (typeof args.days === 'number' && VALID_RANGES.has(args.days)) uiState.rangeDays = args.days;
  if (args.channel === 'stable' || args.channel === 'insiders') {
    if (args.channel !== uiState.channel) {
      uiState.channel = args.channel;
      channelChanged = true;
    }
  }
  if (args.lang === 'en' || args.lang === 'zh') {
    uiState.lang = args.lang;
    uiState.userOverrodeLang = true;
    document.documentElement.lang = args.lang === 'en' ? 'en' : 'zh-CN';
    const panel = document.getElementById('ta-app');
    if (panel) panel.dataset.skeletonReady = '0';
  }
  if (args.scope === 'all' || args.scope === 'app' || args.scope === 'cli') uiState.scope = args.scope;
  if (Array.isArray(args.dates)) {
    uiState.selectedDates = new Set(args.dates.map((d) => String(d || '').trim()).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
  }
  return channelChanged;
}

async function boot() {
  bindEvents();
  if (isStandaloneBrowser) {
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    document.documentElement.setAttribute('data-theme', prefersDark ? 'dark' : 'light');
    renderAll();
    void fetchData(false);
    return;
  }

  app = new App(APP_INFO, {});
  // Register ALL host handlers strictly BEFORE app.connect()
  app.ontoolinput = (params) => {
    const channelChanged = applyToolInputArgs(params?.arguments);
    renderAll();
    if (dataState.connected && channelChanged) void fetchData(false);
  };
  app.ontoolresult = (result) => {
    if (result?.structuredContent && typeof result.structuredContent === 'object') {
      dataState.summary = result.structuredContent;
      if (typeof result.structuredContent.rangeDays === 'number' && VALID_RANGES.has(result.structuredContent.rangeDays)) {
        uiState.rangeDays = result.structuredContent.rangeDays;
      }
    }
    renderAll();
    if (dataState.connected && (!initialFetchStarted || lastFetchedChannel !== uiState.channel)) {
      initialFetchStarted = true;
      void fetchData(false);
    }
  };
  app.ontoolcancelled = () => {
    dataState.loading = false;
    renderAll();
  };
  app.onhostcontextchanged = (ctx) => {
    applyHostContext(ctx);
  };

  renderAll();
  try {
    await app.connect();
    dataState.connected = true;
    applyHostContext(app.getHostContext());
    if (!initialFetchStarted) {
      initialFetchStarted = true;
      void fetchData(false);
    }
  } catch (err) {
    dataState.error = String(err?.message || err || 'Failed to connect MCP App host');
    renderAll();
  }
}

void boot();
