/**
 * Cross-DB aggregation engine:
 * - Resolves parent/root lineage for subagents & /btw forks
 * - Case-folded project voting + /tmp folding
 * - Exact /btw reqId deduplication against non-/btw deflated reqId sets
 * - Shared pricing & Prompt Cache savings computation
 * - Daily + 24-hour circadian rhythm aggregation
 */

import crypto from 'node:crypto';
import { TA_CACHE_SCHEMA_REV, estimateFactCost } from '../shared/pricing.mjs';
import { normalizeDatesFilter, normalizeScope, toLocalDateString, toLocalHour } from '../shared/format.mjs';
import { decompressReqIds } from './parser.mjs';
import { normalizeProjectInfo } from './sqlite-io.mjs';

const reqIdsMemo = new WeakMap();

function getReqIdsCached(reqIdsZ) {
  if (!reqIdsZ) return [];
  let cached = reqIdsMemo.get(reqIdsZ);
  if (!cached) {
    cached = decompressReqIds(reqIdsZ);
    reqIdsMemo.set(reqIdsZ, cached);
  }
  return cached;
}

export function resolveCallScenario(baseScenario, isSubagent, source) {
  if (isSubagent) return 'subagent';
  if (baseScenario === 'planning' || baseScenario === 'memory') return baseScenario;
  if (source === 'cli') return 'internal';
  return baseScenario || 'internal';
}

export function aggregateAnalytics({
  entries,
  summariesByStore,
  storeCounts,
  dbCount,
  failedCount,
  cacheHits,
  cacheMisses,
  elapsedMs,
  userPricingRaw,
  userPricingEntries,
  pricingSourcePath,
  maxDays = 365,
  scope = 'all',
  dates = [],
  nowSec = Math.floor(Date.now() / 1000)
}) {
  const normScope = normalizeScope(scope);
  const normDates = normalizeDatesFilter(dates);
  const dateFilterSet = normDates.length > 0 ? new Set(normDates) : null;
  const cutoffSec = maxDays > 0 && maxDays < 36500 ? nowSec - maxDays * 86400 : 0;
  const minDateStr = cutoffSec > 0 ? toLocalDateString(cutoffSec) : '';

  const rawMetaById = new Map();
  for (const { store, compact } of entries) {
    const id = compact.dbId;
    if (rawMetaById.has(id) && store === 'cli') continue;
    const summaries = summariesByStore.get(store) || new Map();
    const sum = summaries.get(id);
    const tm = compact.trajMeta || {};
    const trajectoryType = Number(tm.trajectoryType || 0);
    const isSideQuestion = trajectoryType === 22;
    const forkParentId = tm.forkParentId || tm.firstForeignCascadeId || '';
    const baseParentId = sum?.parentId || tm.parentId || '';
    const parentId = baseParentId || (isSideQuestion ? forkParentId : '');
    const rawRoot = tm.rootId || '';
    const agentName = sum?.agentName || tm.subagentType || '';
    const isSubagent =
      !isSideQuestion &&
      Boolean((sum && sum.nestingDepth > 0) || baseParentId || agentName || (rawRoot && rawRoot !== id));
    rawMetaById.set(id, {
      id,
      store,
      title: sum?.title || '',
      sideQuestionTitle: tm.sideQuestionTitle || '',
      source: sum?.source || (store === 'cli' ? 'cli' : 'desktop'),
      agentName,
      parentId,
      rawRoot,
      isSubagent,
      isSideQuestion,
      proj: normalizeProjectInfo(sum?.workspaceUris || tm.workspaceUri || '', sum?.projectId || tm.projectId || ''),
      compact
    });
  }

  const resolveRootId = (id) => {
    const seen = new Set();
    let cur = id;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const m = rawMetaById.get(cur);
      if (!m) break;
      if (m.parentId && rawMetaById.has(m.parentId) && m.parentId !== cur) {
        cur = m.parentId;
        continue;
      }
      if (m.rawRoot && rawMetaById.has(m.rawRoot) && m.rawRoot !== cur) {
        cur = m.rawRoot;
        continue;
      }
      return cur;
    }
    const m = rawMetaById.get(id);
    return m?.parentId || m?.rawRoot || id;
  };

  const resolvedMetaById = new Map();
  const projectRegistry = new Map();
  for (const [id, m] of rawMetaById.entries()) {
    const rootId = resolveRootId(id);
    const proj =
      m.proj.key === '__none__' && rootId !== id && rawMetaById.has(rootId) ? rawMetaById.get(rootId).proj : m.proj;
    let reg = projectRegistry.get(proj.key);
    if (!reg) {
      reg = { key: proj.key, path: proj.path, isTemp: proj.isTemp, votes: new Map() };
      projectRegistry.set(proj.key, reg);
    }
    reg.votes.set(proj.rawBasename, (reg.votes.get(proj.rawBasename) || 0) + 1);
    if (!reg.path && proj.path) reg.path = proj.path;

    let fallbackTitle = `会话 ${id.slice(0, 8)}`;
    if (m.isSideQuestion) {
      const sqText = m.sideQuestionTitle || `支线提问 (${id.slice(0, 8)})`;
      fallbackTitle = rootId === id ? `[/btw] ${sqText}` : sqText;
    } else if (m.isSubagent) {
      fallbackTitle = `${m.agentName || 'subagent'} 子任务 (${id.slice(0, 8)})`;
    }

    resolvedMetaById.set(id, {
      id,
      store: m.store,
      title: m.title || fallbackTitle,
      source: m.source,
      agentName: m.agentName,
      parentId: m.parentId || ((m.isSubagent || m.isSideQuestion) && rootId !== id ? rootId : ''),
      rootId,
      isSubagent: m.isSubagent,
      isSideQuestion: m.isSideQuestion,
      projectKey: proj.key,
      compact: m.compact
    });
  }

  const projects = [...projectRegistry.values()]
    .map((p) => {
      let name = p.key;
      if (p.key === '__none__') name = '未绑定项目';
      else if (p.key === '__tmp__') name = '临时目录 (/tmp)';
      else {
        const best = [...p.votes.entries()].sort(
          (a, b) =>
            b[1] - a[1] ||
            (/^[A-Z]/.test(b[0]) ? 1 : 0) - (/^[A-Z]/.test(a[0]) ? 1 : 0) ||
            a[0].localeCompare(b[0])
        )[0];
        name = best?.[0] || p.key;
      }
      return { key: p.key, name, path: p.path, isTemp: p.isTemp };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const projNameByKey = new Map(projects.map((p) => [p.key, p.name]));

  const hasSideQuestions = [...resolvedMetaById.values()].some((m) => m.isSideQuestion);
  const seenRequestIds = hasSideQuestions ? new Set() : null;

  const metaPriority = (m) => (m.isSideQuestion ? 2 : m.isSubagent ? 1 : 0);
  const orderedMetas = [...resolvedMetaById.values()].sort(
    (a, b) => metaPriority(a) - metaPriority(b) || a.id.localeCompare(b.id)
  );

  const factsMap = new Map();
  const conversations = {};
  const dailyMap = new Map();
  const hourlyMap = new Map(); // date\x00store\x00hour -> bin
  const hourlySummary = Array.from({ length: 24 }, (_, hour) => ({ hour, calls: 0, weighted: 0, total: 0 }));
  let totalCalls = 0;

  const addHourly = (date, store, hour, calls, weighted, total) => {
    const hKey = `${date}\x00${store}\x00${hour}`;
    let h = hourlyMap.get(hKey);
    if (!h) {
      h = { date, store, hour, calls: 0, weighted: 0, total: 0 };
      hourlyMap.set(hKey, h);
    }
    h.calls += calls;
    h.weighted += weighted;
    h.total += total;
    const hs = hourlySummary[hour];
    if (hs) {
      hs.calls += calls;
      hs.weighted += weighted;
      hs.total += total;
    }
  };

  for (const meta of orderedMetas) {
    const compact = meta.compact;
    if (!meta.isSideQuestion) {
      if (seenRequestIds && compact.reqIdsZ) {
        for (const reqId of getReqIdsCached(compact.reqIdsZ)) {
          seenRequestIds.add(reqId);
        }
      }
      const modelSet = new Set();
      let convCalls = 0;
      for (const f of compact.facts || []) {
        if (minDateStr && f.date < minDateStr) continue;
        if (dateFilterSet && !dateFilterSet.has(f.date)) continue;
        convCalls += f.calls;
        totalCalls += f.calls;
        modelSet.add(f.model);

        const callIsSubagent = meta.isSubagent || Boolean(f.subagentType);
        const rawSubType =
          f.subagentType === 'worker' && meta.agentName ? meta.agentName : f.subagentType || meta.agentName;
        const subagentType = callIsSubagent ? rawSubType || 'subagent' : '';
        const scenario = resolveCallScenario(f.scenario, callIsSubagent, meta.source);
        const fKey = `${f.date}\x00${meta.id}\x00${meta.store}\x00${f.model}\x00${f.pool}\x00${scenario}\x00${subagentType}`;
        let acc = factsMap.get(fKey);
        if (!acc) {
          acc = {
            date: f.date,
            cid: meta.id,
            store: meta.store,
            model: f.model,
            pool: f.pool,
            scenario,
            subagentType,
            calls: 0,
            inTok: 0,
            cacheRead: 0,
            outTok: 0,
            thinkTok: 0,
            respTok: 0,
            total: 0,
            weighted: 0,
            billable: 0
          };
          factsMap.set(fKey, acc);
        }
        acc.calls += f.calls;
        acc.inTok += f.inTok;
        acc.cacheRead += f.cacheRead;
        acc.outTok += f.outTok;
        acc.thinkTok += f.thinkTok;
        acc.respTok += f.respTok;
        acc.total += f.total;
        acc.weighted += f.weighted;
        acc.billable += f.billable;

        let dAcc = dailyMap.get(f.date);
        if (!dAcc) {
          dAcc = {
            date: f.date,
            calls: 0,
            inTok: 0,
            cacheRead: 0,
            outTok: 0,
            total: 0,
            weighted: 0,
            billable: 0,
            costUsd: 0,
            cacheSavedUsd: 0
          };
          dailyMap.set(f.date, dAcc);
        }
        dAcc.calls += f.calls;
        dAcc.inTok += f.inTok;
        dAcc.cacheRead += f.cacheRead;
        dAcc.outTok += f.outTok;
        dAcc.total += f.total;
        dAcc.weighted += f.weighted;
        dAcc.billable += f.billable;
      }

      if (convCalls === 0) continue;

      for (const h of compact.hours || []) {
        if (minDateStr && h.date < minDateStr) continue;
        if (dateFilterSet && !dateFilterSet.has(h.date)) continue;
        addHourly(h.date, meta.store, h.hour, h.calls, h.weighted, h.total);
      }

      conversations[meta.id] = {
        id: meta.id,
        store: meta.store,
        title: meta.title,
        projectKey: meta.projectKey,
        projectName: projNameByKey.get(meta.projectKey) || '未绑定项目',
        source: meta.source,
        isSubagent: false,
        isSideQuestion: false,
        agentName: meta.agentName,
        parentId: meta.parentId,
        rootId: meta.rootId,
        lastTs: compact.lastTs || compact.mtimeSec || 0,
        models: [...modelSet]
      };
      conversations[meta.id].isSubagent = meta.isSubagent;
    } else {
      const windowCalls = [];
      for (const c of compact.sideCalls || []) {
        if (c.reqId && seenRequestIds) {
          if (seenRequestIds.has(c.reqId)) continue;
          seenRequestIds.add(c.reqId);
        }
        if (cutoffSec > 0 && c.ts < cutoffSec) continue;
        const dateStr = toLocalDateString(c.ts || compact.mtimeSec);
        if (dateFilterSet && !dateFilterSet.has(dateStr)) continue;
        windowCalls.push({ c, date: dateStr });
      }
      if (windowCalls.length === 0) continue;

      let lastTs = 0;
      const modelSet = new Set();
      for (const { c, date } of windowCalls) {
        totalCalls += 1;
        if (c.ts > lastTs) lastTs = c.ts;
        modelSet.add(c.model);
        const scenario = resolveCallScenario(c.baseScenario, false, meta.source);
        const fKey = `${date}\x00${meta.id}\x00${meta.store}\x00${c.model}\x00${c.pool}\x00${scenario}\x00`;
        let acc = factsMap.get(fKey);
        if (!acc) {
          acc = {
            date,
            cid: meta.id,
            store: meta.store,
            model: c.model,
            pool: c.pool,
            scenario,
            subagentType: '',
            calls: 0,
            inTok: 0,
            cacheRead: 0,
            outTok: 0,
            thinkTok: 0,
            respTok: 0,
            total: 0,
            weighted: 0,
            billable: 0
          };
          factsMap.set(fKey, acc);
        }
        acc.calls += 1;
        acc.inTok += c.inTok;
        acc.cacheRead += c.cacheRead;
        acc.outTok += c.outTok;
        acc.thinkTok += c.thinkTok;
        acc.respTok += c.respTok;
        acc.total += c.total;
        acc.weighted += c.weighted;
        acc.billable += c.billable;

        let dAcc = dailyMap.get(date);
        if (!dAcc) {
          dAcc = {
            date,
            calls: 0,
            inTok: 0,
            cacheRead: 0,
            outTok: 0,
            total: 0,
            weighted: 0,
            billable: 0,
            costUsd: 0,
            cacheSavedUsd: 0
          };
          dailyMap.set(date, dAcc);
        }
        dAcc.calls += 1;
        dAcc.inTok += c.inTok;
        dAcc.cacheRead += c.cacheRead;
        dAcc.outTok += c.outTok;
        dAcc.total += c.total;
        dAcc.weighted += c.weighted;
        dAcc.billable += c.billable;

        const hr = toLocalHour(c.ts || compact.mtimeSec);
        addHourly(date, meta.store, hr, 1, c.weighted, c.total);
      }

      conversations[meta.id] = {
        id: meta.id,
        store: meta.store,
        title: meta.title,
        projectKey: meta.projectKey,
        projectName: projNameByKey.get(meta.projectKey) || '未绑定项目',
        source: meta.source,
        isSubagent: false,
        isSideQuestion: true,
        agentName: meta.agentName,
        parentId: meta.parentId,
        rootId: meta.rootId,
        lastTs,
        models: [...modelSet]
      };
    }
  }

  let totalCostUsd = 0;
  let totalCacheSavedUsd = 0;
  const facts = [...factsMap.values()].map((fact) => {
    const cost = estimateFactCost(fact, userPricingEntries);
    const dAcc = dailyMap.get(fact.date);
    if (dAcc) {
      dAcc.costUsd += cost.costUsd;
      dAcc.cacheSavedUsd += cost.cacheSavedUsd;
    }
    totalCostUsd += cost.costUsd;
    totalCacheSavedUsd += cost.cacheSavedUsd;
    return {
      ...fact,
      inCostUsd: cost.inCostUsd,
      cacheCostUsd: cost.cacheCostUsd,
      outCostUsd: cost.outCostUsd,
      costUsd: cost.costUsd,
      cacheSavedUsd: cost.cacheSavedUsd,
      approx: cost.approx
    };
  });
  facts.sort((a, b) => (b.date !== a.date ? b.date.localeCompare(a.date) : b.weighted - a.weighted));

  const usedProjectKeys = new Set(Object.values(conversations).map((c) => c.projectKey));
  const activeProjects = projects.filter((p) => usedProjectKeys.has(p.key));

  const rev = crypto
    .createHash('sha1')
    .update(
      `${TA_CACHE_SCHEMA_REV}|${normScope}|${normDates.join(',')}|${maxDays}|${dbCount}|${totalCalls}|${facts.length}|${totalCostUsd.toFixed(4)}|${JSON.stringify(userPricingRaw || null)}`
    )
    .digest('hex')
    .slice(0, 12);

  return {
    version: 2,
    schemaRev: TA_CACHE_SCHEMA_REV,
    rev,
    generatedAt: new Date(nowSec * 1000).toISOString(),
    nowSec,
    defaultMetric: 'weighted',
    scope: normScope,
    selectedDates: normDates,
    elapsedMs: Number(elapsedMs.toFixed(2)),
    stats: {
      dbCount,
      scannedDbs: entries.length,
      failedDbs: failedCount,
      totalCalls,
      conversationCount: Object.keys(conversations).length,
      projectCount: activeProjects.length,
      cacheHits,
      cacheMisses,
      storeCounts,
      hasCliStore: storeCounts.cli > 0,
      totalCostUsd: Number(totalCostUsd.toFixed(4)),
      totalCacheSavedUsd: Number(totalCacheSavedUsd.toFixed(4))
    },
    pricing: {
      hasCustomPricing: userPricingEntries.length > 0,
      overrides: userPricingRaw || null,
      sourcePath: pricingSourcePath || ''
    },
    projects: activeProjects,
    conversations,
    facts,
    dailySummary: [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    hourlyRows: [...hourlyMap.values()],
    hourlySummary
  };
}
