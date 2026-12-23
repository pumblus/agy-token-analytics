/**
 * Reactive UI state & memoized cross-filtering ViewModel.
 */

import { formatCompactTokens, formatUsd, toLocalDateString } from '../shared/format.mjs';
import { estimateFactCost, parseUserPricingEntries, resolveModelPricing } from '../shared/pricing.mjs';

export const SCENARIO_META = {
  tools: { zh: '工具执行', en: 'Tools', descZh: '读/写/终端/搜索工具调用轮次', descEn: 'File, shell & search tool turns', color: '#cf623c' },
  subagent: { zh: '子 Agent', en: 'Subagents', descZh: 'research / self / browser 等独立轨迹', descEn: 'Isolated sub-agent trajectories', color: '#316696' },
  chat: { zh: '纯对话', en: 'Chat', descZh: '无工具调用的直接问答与总结', descEn: 'Direct Q&A and synthesis', color: '#1d754e' },
  planning: { zh: '规划编排', en: 'Planning', descZh: 'Orchestrator / Plan 架构规划轮次', descEn: 'Orchestrator & plan-mode turns', color: '#6a50ab' },
  memory: { zh: '记忆与压缩', en: 'Memory', descZh: 'MEMORY.md 读写与上下文压缩', descEn: 'MEMORY.md & context compaction', color: '#a86a12' },
  internal: { zh: 'CLI 与内部', en: 'CLI / Internal', descZh: 'CLI 会话、重试与无步关联调用', descEn: 'CLI sessions & unlinked retries', color: '#7c7a72' }
};

export const VALID_RANGES = new Set([1, 7, 30, 90, 365]);

const PREFS_STORAGE_KEY = 'agy-ta-prefs-v1';

function loadSavedPrefs() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREFS_STORAGE_KEY) : null;
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

export function saveUiPrefs() {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({
        metric: uiState.metric,
        rangeDays: uiState.rangeDays,
        dailyMode: uiState.dailyMode,
        ...(uiState.userOverrodeLang ? { lang: uiState.lang } : {})
      })
    );
  } catch {}
}

const savedPrefs = loadSavedPrefs();
const VALID_METRICS = new Set(['weighted', 'cost', 'total', 'billable', 'calls']);
const VALID_DAILY_MODES = new Set(['trend', 'activity', 'cache']);

export const uiState = {
  lang: savedPrefs.lang === 'en' ? 'en' : 'zh',
  userOverrodeLang: savedPrefs.lang === 'en' || savedPrefs.lang === 'zh',
  themeOverride: null, // standalone browser mode toggle
  channel: 'stable',
  scope: 'all',
  metric: VALID_METRICS.has(savedPrefs.metric) ? savedPrefs.metric : 'weighted', // weighted | cost | total | billable | calls
  rangeDays: VALID_RANGES.has(savedPrefs.rangeDays) ? savedPrefs.rangeDays : 30,
  dailyMode: VALID_DAILY_MODES.has(savedPrefs.dailyMode) ? savedPrefs.dailyMode : 'trend', // trend | activity | cache
  modelGroup: 'model', // model | pool
  explorerMode: 'sessions', // sessions | projects
  selectedDates: new Set(),
  lastClickedDate: null,
  selectedProject: 'ALL',
  selectedModel: null,
  selectedScenario: null,
  search: '',
  sort: 'metric',
  onlyLowCache: false,
  sessionLimit: 100,
  expandedIds: new Set(),
  showAllModels: false,
  inspectedSessionId: null,
  pricingDrawerOpen: false,
  updateDrawerOpen: false,
  exportMenuOpen: false
};

export const dataState = {
  mode: 'mcp', // mcp | standalone
  connected: false,
  loading: false,
  error: null,
  rev: '',
  fetchedAt: 0,
  payload: null,
  summary: null,
  userPricingEntries: [],
  update: {
    loading: false,
    applying: false,
    checkedOnce: false,
    info: null,
    error: null,
    applyResult: null
  }
};

export function isEn() {
  return uiState.lang === 'en';
}

export function getMetricVal(obj, metric = uiState.metric) {
  if (!obj) return 0;
  if (metric === 'calls') return obj.calls || 0;
  if (metric === 'cost') return obj.costUsd || 0;
  if (metric === 'total') return obj.total ?? (obj.inTok || 0) + (obj.cacheRead || 0) + (obj.outTok || 0);
  if (metric === 'billable') return obj.billable ?? (obj.inTok || 0) + (obj.outTok || 0);
  return obj.weighted ?? Math.round((obj.inTok || 0) + 0.1 * (obj.cacheRead || 0) + 6 * (obj.outTok || 0));
}

export function fmtMetricVal(obj, metric = uiState.metric, { compact = false } = {}) {
  const v = getMetricVal(obj, metric);
  if (metric === 'cost') return formatUsd(v, { mode: compact ? 'cell' : 'pill' });
  if (metric === 'calls') {
    if (compact && v >= 1000) return `${(v / 1000).toFixed(1)}k`;
    return v.toLocaleString('en-US');
  }
  return formatCompactTokens(v);
}

export function calcCacheRate(obj) {
  const inp = (obj?.inTok || 0) + (obj?.cacheRead || 0);
  return inp > 0 ? obj.cacheRead / inp : null;
}

export function calcDateRangeBounds(rangeDays, nowSec) {
  if (!rangeDays || rangeDays >= 365) return null;
  const eff = Math.max(Number(nowSec) || 0, Math.floor(Date.now() / 1000));
  const end = new Date(eff * 1000);
  end.setHours(0, 0, 0, 0);
  const start = new Date(end.getTime() - (rangeDays - 1) * 86400000);
  return {
    minDate: toLocalDateString(Math.floor(start.getTime() / 1000)),
    maxDate: toLocalDateString(Math.floor(end.getTime() / 1000))
  };
}

export function getHourlyMetricKey(metric = uiState.metric) {
  if (metric === 'calls' || metric === 'total') return metric;
  return 'weighted';
}

export function getHourlyMetricVal(bin, metric = uiState.metric) {
  if (!bin) return 0;
  return bin[getHourlyMetricKey(metric)] || 0;
}

export function calcPrevDateRangeBounds(rangeDays, nowSec) {
  if (!rangeDays || rangeDays >= 365) return null;
  const eff = Math.max(Number(nowSec) || 0, Math.floor(Date.now() / 1000));
  const end = new Date(eff * 1000);
  end.setHours(0, 0, 0, 0);
  const prevEnd = new Date(end.getTime() - rangeDays * 86400000);
  const prevStart = new Date(prevEnd.getTime() - (rangeDays - 1) * 86400000);
  return {
    minDate: toLocalDateString(Math.floor(prevStart.getTime() / 1000)),
    maxDate: toLocalDateString(Math.floor(prevEnd.getTime() / 1000))
  };
}

export function isDateInRange(dateStr, rangeDays, nowSec, pre = undefined) {
  if (!rangeDays || rangeDays >= 365) return true;
  if (!dateStr) return false;
  const bounds = pre !== undefined ? pre : calcDateRangeBounds(rangeDays, nowSec);
  if (!bounds) return true;
  return dateStr >= bounds.minDate && dateStr <= bounds.maxDate;
}

function emptyTotals() {
  return {
    calls: 0,
    inTok: 0,
    cacheRead: 0,
    outTok: 0,
    thinkTok: 0,
    respTok: 0,
    total: 0,
    weighted: 0,
    billable: 0,
    inCostUsd: 0,
    cacheCostUsd: 0,
    outCostUsd: 0,
    costUsd: 0,
    cacheSavedUsd: 0,
    hasApproxCost: false
  };
}

function addTotals(acc, f) {
  acc.calls += f.calls || 0;
  acc.inTok += f.inTok || 0;
  acc.cacheRead += f.cacheRead || 0;
  acc.outTok += f.outTok || 0;
  acc.thinkTok += f.thinkTok || 0;
  acc.respTok += f.respTok || 0;
  acc.total += f.total || 0;
  acc.weighted += f.weighted || 0;
  acc.billable += f.billable || 0;
  const c = f.costUsd !== undefined ? f : estimateFactCost(f, dataState.userPricingEntries);
  acc.inCostUsd += c.inCostUsd || 0;
  acc.cacheCostUsd += c.cacheCostUsd || 0;
  acc.outCostUsd += c.outCostUsd || 0;
  acc.costUsd += c.costUsd || 0;
  acc.cacheSavedUsd += c.cacheSavedUsd || 0;
  if (c.approx || c.hasApproxCost) acc.hasApproxCost = true;
}

function topKey(map) {
  let bk = '';
  let bv = -1;
  for (const [k, v] of map.entries()) {
    if (v > bv) {
      bv = v;
      bk = k;
    }
  }
  return bk;
}

export function resolveRate(modelName, poolName) {
  return resolveModelPricing(modelName, poolName, dataState.userPricingEntries);
}

export function syncPricingEntries() {
  dataState.userPricingEntries = parseUserPricingEntries(dataState.payload?.pricing?.overrides);
}

export function filterAndSortSessions(baseSessions) {
  if (!Array.isArray(baseSessions) || baseSessions.length === 0) return [];
  const kw = String(uiState.search || '').trim().toLowerCase();
  const onlyLow = Boolean(uiState.onlyLowCache);
  const sortBy = uiState.sort || 'metric';
  const metric = uiState.metric || 'weighted';

  const list =
    !onlyLow && !kw
      ? baseSessions.slice()
      : baseSessions.filter((s) => {
          if (onlyLow && !s.lowCacheWarning) return false;
          if (kw && !s._searchHay.includes(kw)) return false;
          return true;
        });

  return list.sort((a, b) => {
    if (sortBy === 'lowCache') return (a.cacheRate ?? 1) - (b.cacheRate ?? 1);
    if (sortBy === 'recent') return (b.lastTs || 0) - (a.lastTs || 0);
    if (sortBy === 'cost') return (b.costUsd || 0) - (a.costUsd || 0);
    if (sortBy === 'total' || sortBy === 'weighted' || sortBy === 'inTok' || sortBy === 'outTok' || sortBy === 'calls') {
      return b[sortBy] - a[sortBy];
    }
    return getMetricVal(b, metric) - getMetricVal(a, metric);
  });
}

function buildHeatmap(dailyMap, { weeks = 26, nowSec, metric, rangeDays, selectedDates, rangeBounds }) {
  const eff = Math.max(Number(nowSec) || 0, Math.floor(Date.now() / 1000));
  const end = new Date(eff * 1000);
  end.setHours(0, 0, 0, 0);
  const endWeekMon = new Date(end.getTime() - ((end.getDay() + 6) % 7) * 86400000);
  const startMon = new Date(endWeekMon.getTime() - (weeks - 1) * 7 * 86400000);

  const days = [];
  const weekCols = [];
  let col = [];
  for (let c = new Date(startMon); c.getTime() <= end.getTime(); c = new Date(c.getTime() + 86400000)) {
    const date = toLocalDateString(Math.floor(c.getTime() / 1000));
    const dow = (c.getDay() + 6) % 7;
    if (dow === 0 && col.length > 0) {
      weekCols.push(col);
      col = [];
    }
    const rec = dailyMap.get(date);
    const dayObj = {
      date,
      month: c.getMonth() + 1,
      calls: rec?.calls || 0,
      inTok: rec?.inTok || 0,
      cacheRead: rec?.cacheRead || 0,
      outTok: rec?.outTok || 0,
      thinkTok: rec?.thinkTok || 0,
      total: rec?.total || 0,
      weighted: rec?.weighted || 0,
      billable: rec?.billable || 0,
      costUsd: rec?.costUsd || 0,
      cacheSavedUsd: rec?.cacheSavedUsd || 0,
      topProject: rec?.topProject || '',
      inRange: isDateInRange(date, rangeDays, eff, rangeBounds),
      selected: selectedDates.has(date),
      level: 0
    };
    days.push(dayObj);
    col.push(dayObj);
  }
  if (col.length > 0) {
    while (col.length < 7) col.push(null);
    weekCols.push(col);
  }

  const pos = days.map((d) => getMetricVal(d, metric)).filter((v) => v > 0).sort((a, b) => a - b);
  const q = (p) => (pos.length ? pos[Math.min(pos.length - 1, Math.floor(pos.length * p))] : 0);
  const [t1, t2, t3] = [q(0.25), q(0.55), q(0.82)];
  for (const d of days) {
    const v = getMetricVal(d, metric);
    d.level = v <= 0 ? 0 : v <= t1 ? 1 : v <= t2 ? 2 : v <= t3 ? 3 : 4;
  }

  let streak = 0;
  for (let i = days.length - 1; i >= 0 && days[i].total > 0; i -= 1) streak += 1;
  return { weeks: weekCols, days, streak };
}

let cachedVm = { key: '', payloadRef: null, vm: null };

export function invalidateViewModel() {
  cachedVm = { key: '', payloadRef: null, vm: null };
}

export function getViewModel() {
  const payload = dataState.payload;
  if (!payload) return null;
  const minuteBucket = Math.floor(Date.now() / 60000);
  const datesKey = [...uiState.selectedDates].sort().join(',');
  const key = `${minuteBucket}|${uiState.scope}|${uiState.metric}|${uiState.rangeDays}|${datesKey}|${uiState.selectedProject}|${uiState.modelGroup}|${uiState.selectedModel || ''}|${uiState.selectedScenario || ''}`;
  if (cachedVm.payloadRef === payload && cachedVm.key === key && cachedVm.vm) {
    return {
      ...cachedVm.vm,
      sessions: filterAndSortSessions(cachedVm.vm.baseSessions)
    };
  }

  const nowSec = Math.max(Number(payload.nowSec) || 0, Math.floor(Date.now() / 1000));
  const facts = Array.isArray(payload.facts) ? payload.facts : [];
  const conversations = payload.conversations || {};
  const activeScope = uiState.scope;
  const hasSelDates = uiState.selectedDates.size > 0;
  const metric = uiState.metric;
  const rangeDays = uiState.rangeDays;
  const rangeBounds = calcDateRangeBounds(rangeDays, nowSec);

  const storeOf = (f, c) => ((f.store || c?.store || (c?.source === 'cli' ? 'cli' : 'app')) === 'cli' ? 'cli' : 'app');

  const matches = (f, opts = {}) => {
    const c = conversations[f.cid];
    if (!opts.ignoreScope && activeScope !== 'all' && storeOf(f, c) !== activeScope) return false;
    if (!opts.ignoreDate && hasSelDates) {
      if (!uiState.selectedDates.has(f.date)) return false;
    } else if (!opts.ignoreRange && rangeBounds && (f.date < rangeBounds.minDate || f.date > rangeBounds.maxDate)) {
      return false;
    }
    if (!opts.ignoreProject && uiState.selectedProject !== 'ALL' && c?.projectKey !== uiState.selectedProject) return false;
    if (!opts.ignoreModel && uiState.selectedModel) {
      if ((uiState.modelGroup === 'pool' ? f.pool : f.model) !== uiState.selectedModel) return false;
    }
    if (!opts.ignoreScenario && uiState.selectedScenario && f.scenario !== uiState.selectedScenario) return false;
    return true;
  };

  const kpiTotals = emptyTotals();
  const prevTotals = emptyTotals();
  const prevRangeBounds = !hasSelDates ? calcPrevDateRangeBounds(rangeDays, nowSec) : null;
  const activeDates = new Map();
  const kpiRootIds = new Set();
  const kpiSubIds = new Set();
  const kpiBtwIds = new Set();
  const kpiProjKeys = new Set();
  const storeSplit = { app: 0, cli: 0 };
  const dailyMap = new Map();
  const dailyProjScores = new Map();
  const modelMap = new Map();
  const scenMap = new Map();
  const rootGroups = new Map();
  const projMap = new Map();
  const scopeProjKeys = new Set();

  for (const f of facts) {
    const c = conversations[f.cid];
    const mv = getMetricVal(f, metric);
    const st = storeOf(f, c);
    if (c?.projectKey && (activeScope === 'all' || st === activeScope)) scopeProjKeys.add(c.projectKey);

    if (matches(f)) {
      addTotals(kpiTotals, f);
      storeSplit[st] += mv;

      let ad = activeDates.get(f.date);
      if (!ad) {
        ad = { date: f.date, ...emptyTotals() };
        activeDates.set(f.date, ad);
      }
      addTotals(ad, f);

      if (c) {
        const rootId = c.rootId && conversations[c.rootId] ? c.rootId : c.id;
        const rootInfo = conversations[rootId] || c;
        kpiRootIds.add(rootId);
        if (c.isSubagent) kpiSubIds.add(c.id);
        if (c.isSideQuestion) kpiBtwIds.add(c.id);
        if (c.projectKey) kpiProjKeys.add(c.projectKey);

        let g = rootGroups.get(rootId);
        if (!g) {
          g = {
            id: rootId,
            title: rootInfo.title,
            projectKey: rootInfo.projectKey,
            projectName: rootInfo.projectName,
            source: rootInfo.source,
            store: rootInfo.store || 'app',
            lastTs: rootInfo.lastTs || 0,
            isSideQuestionRoot: Boolean(rootInfo.isSideQuestion),
            modelScores: new Map(),
            scenarioScores: new Map(),
            modelBreakdown: new Map(),
            dailyBreakdown: new Map(),
            rolled: emptyTotals(),
            childrenMap: new Map()
          };
          rootGroups.set(rootId, g);
        }
        addTotals(g.rolled, f);
        let mb = g.modelBreakdown.get(f.model);
        if (!mb) {
          mb = { model: f.model, pool: f.pool, ...emptyTotals() };
          g.modelBreakdown.set(f.model, mb);
        }
        addTotals(mb, f);

        let db = g.dailyBreakdown.get(f.date);
        if (!db) {
          db = { date: f.date, ...emptyTotals() };
          g.dailyBreakdown.set(f.date, db);
        }
        addTotals(db, f);

        if (f.cid === rootId) {
          g.modelScores.set(f.model, (g.modelScores.get(f.model) || 0) + mv);
          g.scenarioScores.set(f.scenario, (g.scenarioScores.get(f.scenario) || 0) + mv);
        } else {
          let ch = g.childrenMap.get(f.cid);
          if (!ch) {
            const isSideQ = Boolean(c.isSideQuestion);
            ch = {
              id: f.cid,
              title: c.title,
              isSideQuestion: isSideQ,
              agentName: isSideQ ? '/btw' : c.agentName || f.subagentType || 'subagent',
              lastTs: c.lastTs || 0,
              modelScores: new Map(),
              ...emptyTotals()
            };
            g.childrenMap.set(f.cid, ch);
          }
          addTotals(ch, f);
          ch.modelScores.set(f.model, (ch.modelScores.get(f.model) || 0) + mv);
          if (!g.modelScores.size) g.modelScores.set(f.model, mv);
          if (!g.scenarioScores.size) g.scenarioScores.set(f.scenario, mv);
        }
      }
    }

    if (matches(f, { ignoreDate: true, ignoreRange: true })) {
      if (prevRangeBounds && f.date >= prevRangeBounds.minDate && f.date <= prevRangeBounds.maxDate) {
        addTotals(prevTotals, f);
      }
      let dAcc = dailyMap.get(f.date);
      if (!dAcc) {
        dAcc = { date: f.date, ...emptyTotals(), topProject: '' };
        dailyMap.set(f.date, dAcc);
        dailyProjScores.set(f.date, new Map());
      }
      addTotals(dAcc, f);
      if (c?.projectName) {
        const pm = dailyProjScores.get(f.date);
        pm.set(c.projectName, (pm.get(c.projectName) || 0) + mv);
      }
    }

    if (matches(f, { ignoreModel: true })) {
      const mKey = uiState.modelGroup === 'pool' ? f.pool : f.model;
      let mAcc = modelMap.get(mKey);
      if (!mAcc) {
        mAcc = { key: mKey, pool: f.pool, ...emptyTotals() };
        modelMap.set(mKey, mAcc);
      }
      addTotals(mAcc, f);
    }

    if (matches(f, { ignoreScenario: true })) {
      let sAcc = scenMap.get(f.scenario);
      if (!sAcc) {
        sAcc = { key: f.scenario, ...emptyTotals(), subAgents: new Set() };
        scenMap.set(f.scenario, sAcc);
      }
      addTotals(sAcc, f);
      if (f.subagentType) {
        const subLbl = f.subagentType === 'worker' && c?.agentName ? c.agentName : f.subagentType;
        sAcc.subAgents.add(subLbl);
      }
    }

    if (c && matches(f, { ignoreProject: true })) {
      let pAcc = projMap.get(c.projectKey);
      if (!pAcc) {
        pAcc = {
          key: c.projectKey,
          name: c.projectName,
          rootIds: new Set(),
          subIds: new Set(),
          modelScores: new Map(),
          ...emptyTotals()
        };
        projMap.set(c.projectKey, pAcc);
      }
      addTotals(pAcc, f);
      pAcc.rootIds.add(c.rootId && conversations[c.rootId] ? c.rootId : c.id);
      if (c.isSubagent) pAcc.subIds.add(c.id);
      pAcc.modelScores.set(f.model, (pAcc.modelScores.get(f.model) || 0) + mv);
    }
  }

  for (const [dt, dAcc] of dailyMap.entries()) {
    dAcc.topProject = topKey(dailyProjScores.get(dt));
  }

  const heatmap = buildHeatmap(dailyMap, {
    weeks: 26,
    nowSec,
    metric,
    rangeDays,
    selectedDates: uiState.selectedDates,
    rangeBounds
  });

  // Build continuous daily series for the Trend & Cache Efficiency SVG charts
  const trendDays = (() => {
    const windowDays = rangeDays >= 365 ? Math.max(14, Math.min(180, dailyMap.size || 30)) : Math.max(rangeDays, 7);
    const eff = Math.max(Number(nowSec) || 0, Math.floor(Date.now() / 1000));
    const end = new Date(eff * 1000);
    end.setHours(0, 0, 0, 0);
    const out = [];
    for (let i = windowDays - 1; i >= 0; i -= 1) {
      const d = new Date(end.getTime() - i * 86400000);
      const date = toLocalDateString(Math.floor(d.getTime() / 1000));
      const rec = dailyMap.get(date);
      out.push({
        date,
        calls: rec?.calls || 0,
        inTok: rec?.inTok || 0,
        cacheRead: rec?.cacheRead || 0,
        outTok: rec?.outTok || 0,
        thinkTok: rec?.thinkTok || 0,
        total: rec?.total || 0,
        weighted: rec?.weighted || 0,
        billable: rec?.billable || 0,
        costUsd: rec?.costUsd || 0,
        cacheSavedUsd: rec?.cacheSavedUsd || 0,
        topProject: rec?.topProject || '',
        selected: uiState.selectedDates.has(date),
        cacheRate: rec ? calcCacheRate(rec) : null
      });
    }
    return out;
  })();

  // Hourly circadian bins filtered by scope + date range
  const hourlyBins = Array.from({ length: 24 }, (_, hour) => ({ hour, calls: 0, weighted: 0, total: 0 }));
  for (const h of payload.hourlyRows || []) {
    if (activeScope !== 'all' && h.store !== activeScope) continue;
    if (hasSelDates) {
      if (!uiState.selectedDates.has(h.date)) continue;
    } else if (rangeBounds && (h.date < rangeBounds.minDate || h.date > rangeBounds.maxDate)) {
      continue;
    }
    const b = hourlyBins[h.hour];
    if (b) {
      b.calls += h.calls || 0;
      b.weighted += h.weighted || 0;
      b.total += h.total || 0;
    }
  }

  const activeDayList = [...activeDates.values()];
  const peakDay = activeDayList.reduce(
    (best, d) => (!best || getMetricVal(d, metric) > getMetricVal(best, metric) ? d : best),
    null
  );
  const inRangeActive = activeDayList.filter((d) => d.total > 0);
  const avgDaily =
    inRangeActive.length > 0
      ? inRangeActive.reduce((s, d) => s + getMetricVal(d, metric), 0) / inRangeActive.length
      : 0;

  let lowCacheSessionCount = 0;
  const baseSessions = [...rootGroups.values()].map((g) => {
    const cacheRate = calcCacheRate(g.rolled);
    const lowCacheWarning = cacheRate !== null && cacheRate < 0.8 && g.rolled.inTok >= 200000;
    if (lowCacheWarning) lowCacheSessionCount += 1;
    const primaryModel = topKey(g.modelScores);
    const children = [...g.childrenMap.values()]
      .map((ch) => ({ ...ch, primaryModel: topKey(ch.modelScores), cacheRate: calcCacheRate(ch) }))
      .sort((a, b) => getMetricVal(b, metric) - getMetricVal(a, metric));
    let subagentChildCount = 0;
    let btwChildCount = 0;
    for (const ch of children) {
      if (ch.isSideQuestion) btwChildCount += 1;
      else subagentChildCount += 1;
    }
    const displayTitle =
      g.isSideQuestionRoot && !String(g.title || '').startsWith('[/btw]') ? `[/btw] ${g.title}` : g.title;
    const _searchHay =
      `${displayTitle} ${g.projectName} ${g.id} ${primaryModel} ${children.map((x) => `${x.title} ${x.agentName} ${x.id} ${x.primaryModel}`).join(' ')}`.toLowerCase();
    return {
      id: g.id,
      title: displayTitle,
      projectKey: g.projectKey,
      projectName: g.projectName,
      source: g.source,
      store: g.store,
      lastTs: g.lastTs,
      primaryModel,
      primaryScenario: topKey(g.scenarioScores) || 'internal',
      ...g.rolled,
      cacheRate,
      lowCacheWarning,
      subagentChildCount,
      btwChildCount,
      children,
      modelBreakdown: [...g.modelBreakdown.values()].sort((a, b) => getMetricVal(b, metric) - getMetricVal(a, metric)),
      dailyBreakdown: [...g.dailyBreakdown.values()].sort((a, b) => b.date.localeCompare(a.date)),
      _searchHay
    };
  });

  const allProjects = Array.isArray(payload.projects) ? payload.projects : [];
  const projScoreByKey = new Map();
  for (const [pk, p] of projMap.entries()) projScoreByKey.set(pk, getMetricVal(p, metric));
  const scopeProjects = allProjects
    .filter((p) => activeScope === 'all' || scopeProjKeys.has(p.key))
    .sort((a, b) => (projScoreByKey.get(b.key) || 0) - (projScoreByKey.get(a.key) || 0));

  const allModelNames = [...new Set(facts.map((f) => f.model))].sort();
  const curCacheRate = calcCacheRate(kpiTotals);
  const prevCacheRate = prevRangeBounds && prevTotals.calls > 0 ? calcCacheRate(prevTotals) : null;
  const curMetricTotal = getMetricVal(kpiTotals, metric);
  const prevMetricTotal = prevRangeBounds && prevTotals.calls > 0 ? getMetricVal(prevTotals, metric) : 0;
  const deltaMetricPct =
    prevRangeBounds && prevTotals.calls > 0 && prevMetricTotal > 0
      ? ((curMetricTotal - prevMetricTotal) / prevMetricTotal) * 100
      : null;
  const deltaCachePp =
    curCacheRate !== null && prevCacheRate !== null ? (curCacheRate - prevCacheRate) * 100 : null;

  const vm = {
    kpi: {
      ...kpiTotals,
      cacheRate: curCacheRate,
      deltaMetricPct,
      deltaCachePp,
      prevWindowDays: prevRangeBounds ? rangeDays : 0,
      prevCalls: prevTotals.calls,
      activeDays: activeDayList.length,
      windowDays: hasSelDates ? uiState.selectedDates.size : rangeDays >= 365 ? Math.max(1, activeDayList.length) : rangeDays,
      peakDay,
      avgDaily,
      mainSessions: kpiRootIds.size,
      subagentCount: kpiSubIds.size,
      btwCount: kpiBtwIds.size,
      projectCount: kpiProjKeys.size,
      lowCacheSessionCount,
      storeSplit
    },
    heatmap,
    trendDays,
    spark14: trendDays.slice(-14),
    hourlyBins,
    scopeProjects,
    allModelNames,
    models: [...modelMap.values()]
      .map((m) => ({ ...m, cacheRate: calcCacheRate(m) }))
      .sort((a, b) => getMetricVal(b, metric) - getMetricVal(a, metric)),
    scenarios: [...scenMap.values()]
      .map((s) => ({ ...s, subAgents: [...s.subAgents].sort() }))
      .sort((a, b) => getMetricVal(b, metric) - getMetricVal(a, metric)),
    baseSessions,
    sessions: filterAndSortSessions(baseSessions),
    projectsSummary: [...projMap.values()]
      .map((p) => ({
        ...p,
        sessionsCount: p.rootIds.size,
        subagentCount: p.subIds.size,
        topModel: topKey(p.modelScores),
        cacheRate: calcCacheRate(p)
      }))
      .sort((a, b) => getMetricVal(b, metric) - getMetricVal(a, metric))
  };

  cachedVm = { key, payloadRef: payload, vm };
  return vm;
}
