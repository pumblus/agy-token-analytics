/**
 * Compact dictionary-interned Wire v2 codec for MCP App payloads.
 * Shrinks typical payloads by ~8-12x and recomputes derived totals & costs on decode.
 */

import { estimateFactCost, parseUserPricingEntries } from './pricing.mjs';
import { computeWeightedTokens } from './format.mjs';

export const WIRE_VERSION = 2;

function createInterner() {
  const map = new Map();
  const list = [];
  return {
    list,
    intern(val) {
      const key = val == null ? '' : String(val);
      let idx = map.get(key);
      if (idx === undefined) {
        idx = list.length;
        map.set(key, idx);
        list.push(key);
      }
      return idx;
    }
  };
}

export function encodeWirePayload(payload) {
  const dates = createInterner();
  const cids = createInterner();
  const stores = createInterner();
  const models = createInterner();
  const pools = createInterner();
  const scenarios = createInterner();
  const subTypes = createInterner();
  const projKeys = createInterner();

  const projects = (Array.isArray(payload?.projects) ? payload.projects : []).map((p) => {
    const pkIdx = projKeys.intern(p.key);
    return [pkIdx, p.name || p.key, p.path || '', p.isTemp ? 1 : 0];
  });

  const facts = Array.isArray(payload?.facts) ? payload.facts : [];
  const wireFacts = new Array(facts.length);
  for (let i = 0; i < facts.length; i += 1) {
    const f = facts[i];
    wireFacts[i] = [
      dates.intern(f.date),
      cids.intern(f.cid),
      stores.intern(f.store || 'app'),
      models.intern(f.model),
      pools.intern(f.pool),
      scenarios.intern(f.scenario),
      subTypes.intern(f.subagentType || ''),
      f.calls || 0,
      f.inTok || 0,
      f.cacheRead || 0,
      f.outTok || 0,
      f.thinkTok || 0,
      f.respTok || 0
    ];
  }

  const convsObj = payload?.conversations || {};
  const wireConvs = [];
  for (const [id, c] of Object.entries(convsObj)) {
    const cidIdx = cids.intern(id);
    const parentIdx = c.parentId ? cids.intern(c.parentId) : -1;
    const rootIdx = c.rootId ? cids.intern(c.rootId) : cidIdx;
    const flags =
      (c.isSubagent ? 1 : 0) |
      (c.isSideQuestion ? 2 : 0) |
      (c.source === 'cli' ? 4 : 0);
    wireConvs.push([
      cidIdx,
      stores.intern(c.store || 'app'),
      c.title || '',
      projKeys.intern(c.projectKey || '__none__'),
      flags,
      c.agentName || '',
      parentIdx,
      rootIdx,
      c.lastTs || 0
    ]);
  }

  // Hourly rows: [dateIdx, storeIdx, hour, calls, weighted, total]
  const rawHourly = Array.isArray(payload?.hourlyRows) ? payload.hourlyRows : [];
  const wireHourly = rawHourly.map((h) => [
    dates.intern(h.date),
    stores.intern(h.store || 'app'),
    h.hour | 0,
    h.calls || 0,
    h.weighted || 0,
    h.total || 0
  ]);

  return {
    wireVersion: WIRE_VERSION,
    version: payload?.version || 2,
    schemaRev: payload?.schemaRev || 10,
    rev: payload?.rev || '',
    generatedAt: payload?.generatedAt || '',
    nowSec: payload?.nowSec || Math.floor(Date.now() / 1000),
    elapsedMs: payload?.elapsedMs || 0,
    scope: payload?.scope || 'all',
    selectedDates: Array.isArray(payload?.selectedDates) ? payload.selectedDates : [],
    stats: payload?.stats || {},
    pricing: payload?.pricing || { hasCustomPricing: false, overrides: null },
    dict: {
      dates: dates.list,
      cids: cids.list,
      stores: stores.list,
      models: models.list,
      pools: pools.list,
      scenarios: scenarios.list,
      subTypes: subTypes.list,
      projKeys: projKeys.list
    },
    projects,
    convs: wireConvs,
    facts: wireFacts,
    hourly: wireHourly
  };
}

export function decodeWirePayload(wire) {
  if (!wire || wire.wireVersion !== WIRE_VERSION || !wire.dict) {
    return wire;
  }
  const { dates, cids, stores, models, pools, scenarios, subTypes, projKeys } = wire.dict;
  const userPricingEntries = parseUserPricingEntries(wire.pricing?.overrides);

  const projects = (wire.projects || []).map(([pkIdx, name, pPath, isTemp]) => ({
    key: projKeys[pkIdx] ?? '__none__',
    name,
    path: pPath,
    isTemp: Boolean(isTemp)
  }));
  const projNameByKey = new Map(projects.map((p) => [p.key, p.name]));

  const conversations = {};
  const modelSets = new Map();
  for (const row of wire.convs || []) {
    const [cidIdx, storeIdx, title, pkIdx, flags, agentName, parentIdx, rootIdx, lastTs] = row;
    const id = cids[cidIdx];
    const pKey = projKeys[pkIdx] ?? '__none__';
    conversations[id] = {
      id,
      store: stores[storeIdx] || 'app',
      title,
      projectKey: pKey,
      projectName: projNameByKey.get(pKey) || pKey,
      source: (flags & 4) ? 'cli' : 'desktop',
      isSubagent: Boolean(flags & 1),
      isSideQuestion: Boolean(flags & 2),
      agentName,
      parentId: parentIdx >= 0 ? cids[parentIdx] || '' : '',
      rootId: rootIdx >= 0 ? cids[rootIdx] || id : id,
      lastTs,
      models: []
    };
  }

  const dailyMap = new Map();
  const hourlyTotals = Array.from({ length: 24 }, (_, hour) => ({ hour, calls: 0, weighted: 0, total: 0 }));
  const facts = new Array((wire.facts || []).length);

  for (let i = 0; i < wire.facts.length; i += 1) {
    const [dIdx, cidIdx, sIdx, mIdx, pIdx, scIdx, subIdx, calls, inTok, cacheRead, outTok, thinkTok, respTok] =
      wire.facts[i];
    const date = dates[dIdx];
    const cid = cids[cidIdx];
    const store = stores[sIdx] || 'app';
    const model = models[mIdx];
    const pool = pools[pIdx];
    const scenario = scenarios[scIdx];
    const subagentType = subTypes[subIdx] || '';
    const total = inTok + cacheRead + outTok;
    const weighted = computeWeightedTokens(inTok, cacheRead, outTok);
    const billable = inTok + outTok;
    const cost = estimateFactCost({ model, pool, inTok, cacheRead, outTok }, userPricingEntries);

    facts[i] = {
      date,
      cid,
      store,
      model,
      pool,
      scenario,
      subagentType,
      calls,
      inTok,
      cacheRead,
      outTok,
      thinkTok,
      respTok,
      total,
      weighted,
      billable,
      inCostUsd: cost.inCostUsd,
      cacheCostUsd: cost.cacheCostUsd,
      outCostUsd: cost.outCostUsd,
      costUsd: cost.costUsd,
      cacheSavedUsd: cost.cacheSavedUsd,
      approx: cost.approx
    };

    let ms = modelSets.get(cid);
    if (!ms) {
      ms = new Set();
      modelSets.set(cid, ms);
    }
    ms.add(model);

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
    dAcc.calls += calls;
    dAcc.inTok += inTok;
    dAcc.cacheRead += cacheRead;
    dAcc.outTok += outTok;
    dAcc.total += total;
    dAcc.weighted += weighted;
    dAcc.billable += billable;
    dAcc.costUsd += cost.costUsd;
    dAcc.cacheSavedUsd += cost.cacheSavedUsd;
  }

  for (const [cid, ms] of modelSets.entries()) {
    if (conversations[cid]) conversations[cid].models = [...ms];
  }

  const hourlyRows = (wire.hourly || []).map(([dIdx, sIdx, hour, calls, weighted, total]) => {
    const h = hourlyTotals[hour];
    if (h) {
      h.calls += calls;
      h.weighted += weighted;
      h.total += total;
    }
    return { date: dates[dIdx], store: stores[sIdx] || 'app', hour, calls, weighted, total };
  });

  return {
    version: wire.version,
    schemaRev: wire.schemaRev,
    rev: wire.rev,
    generatedAt: wire.generatedAt,
    nowSec: wire.nowSec,
    elapsedMs: wire.elapsedMs,
    defaultMetric: 'weighted',
    scope: wire.scope,
    selectedDates: wire.selectedDates,
    stats: wire.stats,
    pricing: wire.pricing,
    projects,
    conversations,
    facts,
    dailySummary: [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    hourlyRows,
    hourlySummary: hourlyTotals
  };
}
