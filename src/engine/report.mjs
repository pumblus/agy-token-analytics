/**
 * Summary & multi-view analytical report builders shared by MCP tools and terminal CLI.
 */

import { formatCompactTokens, formatUsd, normalizeDatesFilter, normalizeScope, toLocalDateString } from '../shared/format.mjs';

const SCENARIO_LABELS = {
  tools: 'Tool Execution',
  subagent: 'Subagents',
  chat: 'Direct Chat',
  planning: 'Planning / Orchestrator',
  memory: 'Memory & Compaction',
  internal: 'CLI / Retries & Internal'
};

function getMetricValue(obj, metric = 'weighted') {
  if (!obj) return 0;
  if (metric === 'calls') return obj.calls || 0;
  if (metric === 'cost') return obj.costUsd || 0;
  if (metric === 'total') return obj.total || 0;
  if (metric === 'billable') return obj.billable || 0;
  return obj.weighted || 0;
}

function fmtMetric(obj, metric = 'weighted') {
  const v = getMetricValue(obj, metric);
  if (metric === 'cost') return formatUsd(v, { mode: 'pill' });
  if (metric === 'calls') return v.toLocaleString('en-US');
  return formatCompactTokens(v);
}

function filterFacts(payload, { days = 30, scope = 'all', dates = [], project = '', model = '' } = {}) {
  const facts = Array.isArray(payload?.facts) ? payload.facts : [];
  const conversations = payload?.conversations || {};
  const normScope = normalizeScope(scope);
  const normDates = normalizeDatesFilter(dates);
  const dateFilterSet = normDates.length > 0 ? new Set(normDates) : null;
  const nowSec = Number(payload?.nowSec) || Math.floor(Date.now() / 1000);
  const rangeDays = Number(days) || 30;
  let minDate = '';
  let maxDate = '';
  if (!dateFilterSet && rangeDays > 0 && rangeDays < 365) {
    const end = new Date(nowSec * 1000);
    end.setHours(0, 0, 0, 0);
    const start = new Date(end.getTime() - (rangeDays - 1) * 86400000);
    minDate = toLocalDateString(Math.floor(start.getTime() / 1000));
    maxDate = toLocalDateString(Math.floor(end.getTime() / 1000));
  }
  const projKw = String(project || '').trim().toLowerCase();
  const modelKw = String(model || '').trim().toLowerCase();

  const kept = [];
  for (const f of facts) {
    const conv = conversations[f.cid];
    if (normScope !== 'all') {
      const fStore = f.store || conv?.store || (conv?.source === 'cli' ? 'cli' : 'app');
      if (fStore !== normScope) continue;
    }
    if (dateFilterSet) {
      if (!dateFilterSet.has(f.date)) continue;
    } else if (minDate && (f.date < minDate || f.date > maxDate)) {
      continue;
    }
    if (projKw) {
      const pn = String(conv?.projectName || '').toLowerCase();
      if (!pn.includes(projKw)) continue;
    }
    if (modelKw && !String(f.model || '').toLowerCase().includes(modelKw)) continue;
    kept.push(f);
  }
  return { kept, conversations, normScope, normDates, rangeDays, minDate, maxDate };
}

function makeTotals() {
  return { calls: 0, inTok: 0, cacheRead: 0, outTok: 0, thinkTok: 0, total: 0, weighted: 0, billable: 0, costUsd: 0, cacheSavedUsd: 0 };
}

function addTotals(acc, f) {
  acc.calls += f.calls || 0;
  acc.inTok += f.inTok || 0;
  acc.cacheRead += f.cacheRead || 0;
  acc.outTok += f.outTok || 0;
  acc.thinkTok += f.thinkTok || 0;
  acc.total += f.total || 0;
  acc.weighted += f.weighted || 0;
  acc.billable += f.billable || 0;
  acc.costUsd += f.costUsd || 0;
  acc.cacheSavedUsd += f.cacheSavedUsd || 0;
}

function pctCache(acc) {
  const inp = acc.inTok + acc.cacheRead;
  return inp > 0 ? Number(((acc.cacheRead / inp) * 100).toFixed(1)) : null;
}

export function buildAnalyticsSummary(payload, { days = 30, scope = 'all', dates = [] } = {}) {
  const { kept, conversations, normScope, normDates, rangeDays } = filterFacts(payload, { days, scope, dates });
  const ws = makeTotals();
  const convSet = new Set();
  const modelTotals = new Map();
  for (const f of kept) {
    addTotals(ws, f);
    if (f.cid) convSet.add(f.cid);
    let m = modelTotals.get(f.model);
    if (!m) {
      m = { model: f.model, pool: f.pool, ...makeTotals() };
      modelTotals.set(f.model, m);
    }
    addTotals(m, f);
  }
  const cacheRatePct = pctCache(ws);
  const topModels = [...modelTotals.values()]
    .sort((a, b) => b.weighted - a.weighted)
    .slice(0, 6)
    .map((m) => ({
      model: m.model,
      pool: m.pool,
      calls: m.calls,
      weighted: m.weighted,
      total: m.total,
      cacheRatePct: pctCache(m),
      costUsd: Number(m.costUsd.toFixed(4)),
      cacheSavedUsd: Number(m.cacheSavedUsd.toFixed(4))
    }));

  return {
    version: payload?.version || 2,
    rev: payload?.rev || '',
    generatedAt: payload?.generatedAt || new Date().toISOString(),
    rangeDays,
    scope: normScope,
    selectedDates: normDates,
    elapsedMs: payload?.elapsedMs || 0,
    stats: payload?.stats || {
      dbCount: 0,
      scannedDbs: 0,
      failedDbs: 0,
      totalCalls: 0,
      conversationCount: 0,
      projectCount: 0,
      cacheHits: 0,
      cacheMisses: 0,
      storeCounts: { all: 0, app: 0, cli: 0 },
      hasCliStore: false
    },
    windowSummary: {
      calls: ws.calls,
      conversations: convSet.size,
      inTok: ws.inTok,
      cacheRead: ws.cacheRead,
      outTok: ws.outTok,
      thinkTok: ws.thinkTok,
      total: ws.total,
      weighted: ws.weighted,
      billable: ws.billable,
      cacheRatePct,
      costUsd: Number(ws.costUsd.toFixed(4)),
      cacheSavedUsd: Number(ws.cacheSavedUsd.toFixed(4)),
      costFormatted: formatUsd(ws.costUsd, { mode: 'pill' }),
      cacheSavedFormatted: formatUsd(ws.cacheSavedUsd, { mode: 'pill' })
    },
    topModels,
    hasCustomPricing: Boolean(payload?.pricing?.hasCustomPricing)
  };
}

export function buildUsageReport(
  payload,
  { view = 'overview', days = 30, scope = 'all', dates = [], project = '', model = '', metric = 'weighted', limit = 15 } = {}
) {
  const safeMetric = ['weighted', 'cost', 'total', 'billable', 'calls'].includes(metric) ? metric : 'weighted';
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 15));
  const { kept, conversations, normScope, normDates, rangeDays, minDate, maxDate } = filterFacts(payload, {
    days,
    scope,
    dates,
    project,
    model
  });

  const totals = makeTotals();
  const rootGroups = new Map();
  const modelMap = new Map();
  const projMap = new Map();
  const dailyMap = new Map();
  const scenMap = new Map();
  const convSet = new Set();

  for (const f of kept) {
    addTotals(totals, f);
    if (f.cid) convSet.add(f.cid);
    const c = conversations[f.cid];

    let mm = modelMap.get(f.model);
    if (!mm) {
      mm = { model: f.model, pool: f.pool, ...makeTotals() };
      modelMap.set(f.model, mm);
    }
    addTotals(mm, f);

    const pKey = c?.projectKey || '__none__';
    const pName = c?.projectName || '未绑定项目';
    let pm = projMap.get(pKey);
    if (!pm) {
      pm = { key: pKey, project: pName, sessions: new Set(), ...makeTotals() };
      projMap.set(pKey, pm);
    }
    addTotals(pm, f);
    if (c) pm.sessions.add(c.rootId && conversations[c.rootId] ? c.rootId : c.id);

    let dm = dailyMap.get(f.date);
    if (!dm) {
      dm = { date: f.date, ...makeTotals() };
      dailyMap.set(f.date, dm);
    }
    addTotals(dm, f);

    let sm = scenMap.get(f.scenario);
    if (!sm) {
      sm = { scenario: f.scenario, label: SCENARIO_LABELS[f.scenario] || f.scenario, ...makeTotals() };
      scenMap.set(f.scenario, sm);
    }
    addTotals(sm, f);

    if (c) {
      const rootId = c.rootId && conversations[c.rootId] ? c.rootId : c.id;
      const rootInfo = conversations[rootId] || c;
      let g = rootGroups.get(rootId);
      if (!g) {
        g = {
          id: rootId,
          title: rootInfo.title,
          project: rootInfo.projectName,
          source: rootInfo.source,
          lastTs: rootInfo.lastTs || 0,
          children: new Set(),
          ...makeTotals()
        };
        rootGroups.set(rootId, g);
      }
      addTotals(g, f);
      if (f.cid !== rootId) g.children.add(f.cid);
    }
  }

  const rangeLabel = normDates.length > 0 ? normDates.join(', ') : rangeDays >= 365 ? 'All time' : `Last ${rangeDays}d`;
  const scopeLabel = normScope === 'all' ? 'All (App + CLI)' : normScope.toUpperCase();
  const cacheHit = pctCache(totals);
  const header = `Token Analytics · ${rangeLabel} · ${scopeLabel}`;
  const kpiLine = `Calls: ${totals.calls.toLocaleString('en-US')} | Sessions: ${rootGroups.size} (${convSet.size} trajectories) | Total: ${formatCompactTokens(totals.total)} | Equiv.: ${formatCompactTokens(totals.weighted)} | Cache Hit: ${cacheHit ?? '--'}% | Est. API: ~${formatUsd(totals.costUsd, { mode: 'exact' })} | Cache Saved: ~${formatUsd(totals.cacheSavedUsd, { mode: 'exact' })}`;

  const models = [...modelMap.values()]
    .sort((a, b) => getMetricValue(b, safeMetric) - getMetricValue(a, safeMetric))
    .map((m) => ({ ...m, cacheRatePct: pctCache(m) }));
  const projects = [...projMap.values()]
    .map((p) => ({ ...p, sessionCount: p.sessions.size, sessions: undefined, cacheRatePct: pctCache(p) }))
    .sort((a, b) => getMetricValue(b, safeMetric) - getMetricValue(a, safeMetric));
  const sessions = [...rootGroups.values()]
    .map((s) => ({
      ...s,
      childCount: s.children.size,
      children: undefined,
      cacheRatePct: pctCache(s),
      lowCache: (pctCache(s) ?? 100) < 80 && s.inTok >= 200000
    }))
    .sort((a, b) => getMetricValue(b, safeMetric) - getMetricValue(a, safeMetric));
  const daily = [...dailyMap.values()]
    .map((d) => ({ ...d, cacheRatePct: pctCache(d) }))
    .sort((a, b) => b.date.localeCompare(a.date));
  const scenarios = [...scenMap.values()]
    .map((s) => ({ ...s, cacheRatePct: pctCache(s) }))
    .sort((a, b) => getMetricValue(b, safeMetric) - getMetricValue(a, safeMetric));

  const hourlyBins = Array.from({ length: 24 }, (_, hour) => ({ hour, calls: 0, weighted: 0, total: 0 }));
  for (const h of payload?.hourlyRows || []) {
    if (normScope !== 'all' && h.store !== normScope) continue;
    if (normDates.length > 0) {
      if (!normDates.includes(h.date)) continue;
    } else if (minDate && (h.date < minDate || h.date > maxDate)) {
      continue;
    }
    const b = hourlyBins[h.hour];
    if (b) {
      b.calls += h.calls;
      b.weighted += h.weighted;
      b.total += h.total;
    }
  }

  const lines = [`## ${header}`, '', kpiLine, ''];
  let data;

  if (view === 'models') {
    const sliced = models.slice(0, safeLimit);
    lines.push('| Model | Pool | Calls | Cache % | Equiv. | Total | Est. API | Saved |');
    lines.push('| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const m of sliced) {
      lines.push(
        `| ${m.model} | ${m.pool} | ${m.calls} | ${m.cacheRatePct ?? '--'}% | ${formatCompactTokens(m.weighted)} | ${formatCompactTokens(m.total)} | ${formatUsd(m.costUsd, { mode: 'pill' })} | ${formatUsd(m.cacheSavedUsd, { mode: 'pill' })} |`
      );
    }
    data = { totals, models: sliced };
  } else if (view === 'projects') {
    const sliced = projects.slice(0, safeLimit);
    lines.push('| Project | Sessions | Calls | Cache % | Equiv. | Total | Est. API |');
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const p of sliced) {
      lines.push(
        `| ${p.project} | ${p.sessionCount} | ${p.calls} | ${p.cacheRatePct ?? '--'}% | ${formatCompactTokens(p.weighted)} | ${formatCompactTokens(p.total)} | ${formatUsd(p.costUsd, { mode: 'pill' })} |`
      );
    }
    data = { totals, projects: sliced };
  } else if (view === 'sessions' || view === 'low_cache') {
    const base =
      view === 'low_cache'
        ? sessions.filter((s) => s.lowCache).sort((a, b) => (a.cacheRatePct ?? 100) - (b.cacheRatePct ?? 100))
        : sessions;
    const sliced = base.slice(0, safeLimit);
    if (sliced.length === 0) {
      lines.push(view === 'low_cache' ? 'No low-cache warning sessions (<80% hit rate & >=200k uncached input).' : 'No matching sessions.');
    } else {
      lines.push('| Session | Project | Calls | Cache % | In | Equiv. | Est. API |');
      lines.push('| :--- | :--- | ---: | ---: | ---: | ---: | ---: |');
      for (const s of sliced) {
        const title = String(s.title || s.id.slice(0, 8)).replace(/\|/g, '/').slice(0, 48);
        lines.push(
          `| ${title} | ${s.project} | ${s.calls} | ${s.cacheRatePct ?? '--'}% | ${formatCompactTokens(s.inTok)} | ${formatCompactTokens(s.weighted)} | ${formatUsd(s.costUsd, { mode: 'pill' })} |`
        );
      }
    }
    data = { totals, sessions: sliced };
  } else if (view === 'daily') {
    const sliced = daily.slice(0, safeLimit);
    lines.push('| Date | Calls | Cache % | In | Cache | Out | Equiv. | Est. API |');
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const d of sliced) {
      lines.push(
        `| ${d.date} | ${d.calls} | ${d.cacheRatePct ?? '--'}% | ${formatCompactTokens(d.inTok)} | ${formatCompactTokens(d.cacheRead)} | ${formatCompactTokens(d.outTok)} | ${formatCompactTokens(d.weighted)} | ${formatUsd(d.costUsd, { mode: 'pill' })} |`
      );
    }
    data = { totals, daily: sliced };
  } else if (view === 'scenarios') {
    lines.push('| Scenario | Calls | Share | Equiv. | Total | Est. API |');
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: |');
    const sumVal = Math.max(1, scenarios.reduce((a, s) => a + getMetricValue(s, safeMetric), 0));
    for (const s of scenarios) {
      const share = ((getMetricValue(s, safeMetric) / sumVal) * 100).toFixed(1);
      lines.push(
        `| ${s.label} | ${s.calls} | ${share}% | ${formatCompactTokens(s.weighted)} | ${formatCompactTokens(s.total)} | ${formatUsd(s.costUsd, { mode: 'pill' })} |`
      );
    }
    data = { totals, scenarios };
  } else if (view === 'hourly') {
    const maxW = Math.max(1, ...hourlyBins.map((h) => h.weighted));
    const blocks = ' ▁▂▃▄▅▆▇█';
    lines.push('| Hour | Calls | Equiv. | Activity |');
    lines.push('| :--- | ---: | ---: | :--- |');
    for (const h of hourlyBins) {
      const barLen = Math.round((h.weighted / maxW) * 16);
      const bar = h.weighted > 0 ? blocks[8].repeat(Math.max(1, barLen)) : '·';
      lines.push(`| ${String(h.hour).padStart(2, '0')}:00 | ${h.calls} | ${formatCompactTokens(h.weighted)} | \`${bar}\` |`);
    }
    data = { totals, hourly: hourlyBins };
  } else {
    // overview
    const topM = models.slice(0, 5);
    const topP = projects.slice(0, 5);
    lines.push('### Top Models');
    lines.push('| Model | Calls | Cache % | Usage | Est. API |');
    lines.push('| :--- | ---: | ---: | ---: | ---: |');
    for (const m of topM) {
      lines.push(
        `| ${m.model} | ${m.calls} | ${m.cacheRatePct ?? '--'}% | ${fmtMetric(m, safeMetric)} | ${formatUsd(m.costUsd, { mode: 'pill' })} |`
      );
    }
    lines.push('');
    lines.push('### Top Projects');
    lines.push('| Project | Sessions | Cache % | Usage | Est. API |');
    lines.push('| :--- | ---: | ---: | ---: | ---: |');
    for (const p of topP) {
      lines.push(
        `| ${p.project} | ${p.sessionCount} | ${p.cacheRatePct ?? '--'}% | ${fmtMetric(p, safeMetric)} | ${formatUsd(p.costUsd, { mode: 'pill' })} |`
      );
    }
    const lowCacheCount = sessions.filter((s) => s.lowCache).length;
    if (lowCacheCount > 0) {
      lines.push('');
      lines.push(`> ${lowCacheCount} session(s) have <80% prompt cache hit rate with >=200k uncached input. Run \`usage_report\` with \`view: "low_cache"\` to inspect.`);
    }
    data = { totals, models: topM, projects: topP, scenarios, daily: daily.slice(0, 14), hourly: hourlyBins, lowCacheCount };
  }

  return {
    view,
    rangeDays,
    scope: normScope,
    metric: safeMetric,
    summaryText: `${header} — ${kpiLine}`,
    markdown: lines.join('\n'),
    data
  };
}
