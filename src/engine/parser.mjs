/**
 * Trajectory SQLite parser with exact domain parity:
 * - /btw fork snapshot (trajectory_type === 22) dedup & parent folding
 * - step_type === 23 compaction billing
 * - MEMORY.md / knowledge/ / memories/ attribution
 * - Orchestrator / plan mode attribution
 * - Incremental step/gen anchor validation for hot DBs
 * - Pre-aggregation of non-/btw DBs into compact facts + hourly bins + deflated reqId sets
 */

import path from 'node:path';
import zlib from 'node:zlib';
import {
  TA_ENUM_ID_INFO,
  TA_MEM_FILE_RE,
  classifyModelPool,
  formatOrchestratorModelLabel,
  normalizeModelLabel
} from '../shared/pricing.mjs';
import { computeWeightedTokens, toLocalDateString, toLocalHour } from '../shared/format.mjs';
import {
  fieldToStr,
  getAllFields,
  getField,
  parsePackedVarints,
  parseProtoAll,
  textDecoder
} from './proto.mjs';
import { withReadOnlyDb } from './sqlite-io.mjs';

const STEPS_SELECT_BASE = `SELECT idx, step_type, metadata,
  CASE
    WHEN step_type = 14 THEN step_payload
    WHEN step_type = 101 THEN substr(step_payload, 1, 1024)
    ELSE NULL
  END AS step_payload
  FROM steps`;

function inspectToolArgsForMemory(toolName, argsBuf) {
  if (/^memory_/i.test(toolName)) return true;
  if (!argsBuf || argsBuf.length === 0) return false;
  const headSample = textDecoder.decode(argsBuf.length > 4096 ? argsBuf.subarray(0, 4096) : argsBuf);
  if (!/memory|memories|knowledge/i.test(headSample)) return false;
  try {
    const obj = JSON.parse(textDecoder.decode(argsBuf));
    const pathVal = String(
      obj?.Path || obj?.TargetFile || obj?.File || obj?.path || obj?.file_path || obj?.uri || ''
    ).trim();
    return Boolean(pathVal && TA_MEM_FILE_RE.test(pathVal));
  } catch {
    return false;
  }
}

function inspectStepMetadata(metaBuf, isToolStep, isCompactionStep = false) {
  let ts = 0;
  let isExitPlan = false;
  let hasMemoryPath = false;
  let compUsageBuf = null;
  if (!metaBuf || !metaBuf.length) return { ts, isExitPlan, hasMemoryPath, compUsageBuf };
  let toolChecked = !isToolStep;
  for (const fld of parseProtoAll(metaBuf, true)) {
    if (ts === 0 && fld.w === 2 && fld.buf.length >= 2 && fld.buf.length <= 24) {
      const sec = getField(parseProtoAll(fld.buf), 1)?.v;
      if (sec && sec > 1700000000 && sec < 1950000000) ts = sec;
    } else if (!toolChecked && fld.f === 4 && fld.w === 2 && fld.buf.length >= 8) {
      toolChecked = true;
      let tName = '';
      let tArgsBuf = null;
      for (const tcFld of parseProtoAll(fld.buf, true)) {
        if (tcFld.f === 2 && tcFld.w === 2 && !tcFld.partial) {
          tName = textDecoder.decode(tcFld.buf);
        } else if (tcFld.f === 3 && tcFld.w === 2) {
          tArgsBuf = tcFld.buf;
        }
      }
      if (tName === 'exit_plan_mode') isExitPlan = true;
      hasMemoryPath = inspectToolArgsForMemory(tName, tArgsBuf);
    } else if (isCompactionStep && !compUsageBuf && fld.f === 9 && fld.w === 2 && !fld.partial && fld.buf.length >= 4) {
      compUsageBuf = fld.buf;
    }
    if (ts > 0 && toolChecked && (!isCompactionStep || compUsageBuf !== null)) break;
  }
  return { ts, isExitPlan, hasMemoryPath, compUsageBuf };
}

function resolveStepLookup(stepTs, fallbackSec) {
  const sorted = [...stepTs.keys()].sort((a, b) => a - b);
  return (stepIdx) => {
    if (stepTs.has(stepIdx)) return stepTs.get(stepIdx);
    let lo = 0;
    let hi = sorted.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (sorted[mid] <= stepIdx) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (best >= 0) return stepTs.get(sorted[best]);
    return sorted.length > 0 ? stepTs.get(sorted[0]) : fallbackSec;
  };
}

function extractUserStepPlanConfig(payloadBuf) {
  if (!payloadBuf || !payloadBuf.length) return null;
  const u19 = getField(parseProtoAll(payloadBuf), 19);
  if (!u19?.buf) return null;
  const u19Fields = parseProtoAll(u19.buf);
  let plannerEnum = 0;
  let execEnum = 0;
  let planFlag = false;
  const mc12 = getField(u19Fields, 12);
  if (mc12?.buf) {
    const mc1 = getField(parseProtoAll(mc12.buf), 1);
    if (mc1?.buf) {
      const mcFields = parseProtoAll(mc1.buf);
      plannerEnum = getField(mcFields, 1)?.v || 0;
      const f60 = getField(mcFields, 60);
      if (f60?.buf) execEnum = getField(parseProtoAll(f60.buf), 1)?.v || 0;
    }
  }
  const u18 = getField(u19Fields, 18);
  if (u18?.buf) {
    const f3 = getField(parseProtoAll(u18.buf), 3);
    if (f3?.buf) {
      const f1 = getField(parseProtoAll(f3.buf), 1);
      if (f1?.buf) planFlag = parseProtoAll(f1.buf).some((x) => x.f === 6 && x.v === 1);
    }
  }
  return { orchestrator: Boolean(execEnum > 0 || planFlag), plannerEnum, execEnum };
}

function resolvePlanStateLookup(planTimeline) {
  if (!Array.isArray(planTimeline) || planTimeline.length === 0) return () => null;
  return (stepIdx) => {
    let lo = 0;
    let hi = planTimeline.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (planTimeline[mid].idx <= stepIdx) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best >= 0 ? planTimeline[best] : null;
  };
}

function extractUserStepPromptSnippet(payloadBuf, maxChars = 48) {
  if (!payloadBuf) return '';
  try {
    const top = parseProtoAll(payloadBuf);
    for (const f19 of getAllFields(top, 19)) {
      if (!f19?.buf) continue;
      const sub = parseProtoAll(f19.buf);
      const txt = fieldToStr(getField(sub, 2)).replace(/\s+/g, ' ').trim();
      if (txt) {
        return txt.length > maxChars ? `${txt.slice(0, maxChars - 1)}…` : txt;
      }
    }
  } catch {}
  return '';
}

function parseGenMetadataRowToCall(
  row,
  { dbId = '', isSideQuestion = false, lookupTs, lookupPlanState, stepByIdx, compactionStepIndices, trajParentId, state }
) {
  const top = parseProtoAll(row.data);
  const chatField = getField(top, 1);
  if (!chatField?.buf) return null;
  const chat = parseProtoAll(chatField.buf);
  const usageField = getField(chat, 4);
  if (!usageField?.buf) return null;
  const usage = parseProtoAll(usageField.buf);

  const kv = {};
  for (const entry of getAllFields(chat, 20)) {
    const pair = parseProtoAll(entry.buf);
    const k = fieldToStr(getField(pair, 1));
    if (k) kv[k] = fieldToStr(getField(pair, 2));
  }

  const cascadeId = String(kv.cascade_id || '').trim();
  const reqId = String(kv.request_id || '').trim();
  if (cascadeId && dbId && cascadeId !== dbId) {
    if (!state.firstForeignCascadeId) state.firstForeignCascadeId = cascadeId;
    return null;
  }

  const stepIndicesField = getField(top, 2);
  const stepIndices = stepIndicesField?.buf ? parsePackedVarints(stepIndicesField.buf) : [];
  const refStep = stepIndices.length > 0 ? stepIndices[0] : Number(kv.last_step_index) || 0;
  const ts = lookupTs(refStep);

  let hasStep132 = false;
  let hasStep15 = false;
  let hasLinkedStep = false;
  let hasMemoryStep = false;
  let hasExitPlanStep = false;
  let hasNearbyCompaction = false;
  for (const sIdx of stepIndices) {
    const info = stepByIdx.get(sIdx);
    if (info) {
      hasLinkedStep = true;
      if (info.stepType === 132) hasStep132 = true;
      else if (info.stepType === 15) hasStep15 = true;
      if (info.hasMemoryPath) hasMemoryStep = true;
      if (info.isExitPlan) hasExitPlanStep = true;
    }
    if (
      compactionStepIndices.has(sIdx) ||
      compactionStepIndices.has(sIdx - 1) ||
      compactionStepIndices.has(sIdx + 1)
    ) {
      hasNearbyCompaction = true;
    }
  }
  if (!hasNearbyCompaction && stepIndices.length === 0 && refStep > 0) {
    hasNearbyCompaction =
      compactionStepIndices.has(refStep) ||
      compactionStepIndices.has(refStep - 1) ||
      compactionStepIndices.has(refStep + 1);
  }

  const slug = fieldToStr(getField(chat, 19));
  const rawLabel = fieldToStr(getField(chat, 21));
  const enumId = getField(usage, 1)?.v || getField(chat, 3)?.v || 0;
  const apiProvider = getField(usage, 6)?.v || 0;
  const modelEnum = kv.model_enum || '';
  const usedClaude = kv.used_claude || '';
  const baseLabel = normalizeModelLabel({ label: rawLabel, slug, modelEnum, enumId });
  const pool = classifyModelPool({ label: baseLabel, slug, modelEnum, usedClaude, apiProvider });
  if (state.localEnumMap && enumId > 0 && !baseLabel.startsWith('model-') && !state.localEnumMap.has(enumId)) {
    state.localEnumMap.set(enumId, { model: baseLabel, pool });
  }

  const slugLower = String(slug || '').toLowerCase();
  const labelTrim = String(baseLabel || '').trim();
  const planSt = lookupPlanState(refStep);
  let isOrchestratorPlanning = false;
  if (slugLower.includes('worker')) {
    isOrchestratorPlanning = false;
  } else if (slugLower.includes('orchestrator') || /^orchestrator\b/i.test(labelTrim)) {
    isOrchestratorPlanning = true;
  } else if (hasExitPlanStep) {
    isOrchestratorPlanning = true;
  } else if (planSt?.orchestrator) {
    if (planSt.plannerEnum > 0 && planSt.execEnum > 0 && planSt.plannerEnum !== planSt.execEnum) {
      isOrchestratorPlanning = enumId === planSt.plannerEnum;
    } else {
      isOrchestratorPlanning = Boolean(planSt.inPlanPhase);
    }
  }

  let baseScenario = 'internal';
  if (isOrchestratorPlanning) {
    baseScenario = 'planning';
  } else if (hasNearbyCompaction || hasMemoryStep) {
    baseScenario = 'memory';
  } else if (hasLinkedStep) {
    if (hasStep132) baseScenario = 'tools';
    else if (hasStep15) baseScenario = 'chat';
  }

  const inTok = getField(usage, 2)?.v || 0;
  const outTok = getField(usage, 3)?.v || 0;
  const cacheRead = getField(usage, 5)?.v || 0;
  const thinkTok = getField(usage, 9)?.v || 0;
  const respTok = getField(usage, 10)?.v || 0;

  const subagentType = String(kv.subagent_type || '').trim();
  const parentCascadeId = String(kv.parent_cascade_id || '').trim();
  const rootCascadeId = String(kv.root_cascade_id || '').trim();
  if (!state.firstParentCascadeId && parentCascadeId) state.firstParentCascadeId = parentCascadeId;
  if (!state.firstRootCascadeId && rootCascadeId) state.firstRootCascadeId = rootCascadeId;
  if (!state.firstSubagentType && subagentType) state.firstSubagentType = subagentType;
  if (inTok === 0 && cacheRead === 0 && outTok === 0) return null;

  const isSubagentCall = !isSideQuestion && Boolean(trajParentId || state.firstParentCascadeId || subagentType);
  const finalModelLabel =
    isOrchestratorPlanning && !isSubagentCall ? formatOrchestratorModelLabel(baseLabel) : baseLabel;
  if (!subagentType && !baseLabel.startsWith('model-')) {
    state.lastMainModel = baseLabel;
    state.lastMainPool = pool;
  }

  return {
    gIdx: row.idx,
    reqId,
    ts,
    model: finalModelLabel,
    pool,
    inTok,
    cacheRead,
    outTok,
    thinkTok,
    respTok,
    total: inTok + cacheRead + outTok,
    weighted: computeWeightedTokens(inTok, cacheRead, outTok),
    billable: inTok + outTok,
    baseScenario,
    subagentType
  };
}

function ingestStepRow(
  row,
  stepTs,
  stepByIdx,
  compactionStepIndices,
  planTimeline,
  planCursor,
  rawCompactions,
  { isSideQuestion = false, forkStepIdx = -1 } = {}
) {
  const isComp = row.step_type === 23;
  const { ts, isExitPlan, hasMemoryPath, compUsageBuf } = inspectStepMetadata(
    row.metadata,
    row.step_type === 132,
    isComp
  );
  if (ts > 0) stepTs.set(row.idx, ts);
  if (isComp) {
    compactionStepIndices.add(row.idx);
    if (rawCompactions && !(isSideQuestion && forkStepIdx >= 0 && row.idx <= forkStepIdx) && compUsageBuf) {
      const cu = parseProtoAll(compUsageBuf);
      const inTok = getField(cu, 2)?.v || 0;
      const outTok = getField(cu, 3)?.v || 0;
      const cacheRead = getField(cu, 5)?.v || 0;
      if (inTok + cacheRead + outTok > 0) {
        rawCompactions.set(row.idx, {
          stepIdx: row.idx,
          ts,
          enumId: getField(cu, 1)?.v || 0,
          apiProvider: getField(cu, 6)?.v || 0,
          reqId: fieldToStr(getField(cu, 7)).trim(),
          inTok,
          outTok,
          cacheRead,
          thinkTok: getField(cu, 9)?.v || 0,
          respTok: getField(cu, 10)?.v || 0
        });
      }
    }
  }
  if (row.step_type === 14 && row.step_payload) {
    const cfg = extractUserStepPlanConfig(row.step_payload);
    if (cfg) {
      planCursor.cur = { ...cfg, inPlanPhase: cfg.orchestrator };
      planTimeline.push({ ...planCursor.cur, idx: row.idx });
    }
  } else if (row.step_type === 101 && row.step_payload && planCursor.cur.orchestrator) {
    const headStr = textDecoder.decode(row.step_payload);
    if (headStr.includes('Plan mode is off:') && planCursor.cur.inPlanPhase) {
      planCursor.cur = { ...planCursor.cur, inPlanPhase: false };
      planTimeline.push({ ...planCursor.cur, idx: row.idx });
    } else if (headStr.includes('[plan review]') && !planCursor.cur.inPlanPhase) {
      planCursor.cur = { ...planCursor.cur, inPlanPhase: true };
      planTimeline.push({ ...planCursor.cur, idx: row.idx });
    }
  }
  stepByIdx.set(row.idx, { stepType: row.step_type, hasMemoryPath, isExitPlan });
}

function appendCompactionCalls(calls, rawCompactions, { lookupTs, lineageState }) {
  if (!rawCompactions || rawCompactions.size === 0) return;
  const localReqIds = new Set(calls.map((c) => c.reqId).filter(Boolean));
  const localEnumMap = lineageState.localEnumMap || new Map();
  let appended = false;
  for (const rc of rawCompactions.values()) {
    if (rc.reqId && localReqIds.has(rc.reqId)) continue;
    if (rc.reqId) localReqIds.add(rc.reqId);
    const localHit = rc.enumId > 0 ? localEnumMap.get(rc.enumId) : null;
    const staticHit = rc.enumId > 0 ? TA_ENUM_ID_INFO[rc.enumId] : null;
    const model =
      localHit?.model ||
      (staticHit ? normalizeModelLabel({ label: staticHit.label, slug: staticHit.slug, enumId: rc.enumId }) : '') ||
      lineageState.lastMainModel ||
      normalizeModelLabel({ enumId: rc.enumId });
    const pool =
      localHit?.pool ||
      (lineageState.lastMainPool && model === lineageState.lastMainModel
        ? lineageState.lastMainPool
        : classifyModelPool({ label: model, slug: staticHit?.slug || '', apiProvider: rc.apiProvider }));
    const ts = rc.ts > 0 ? rc.ts : lookupTs(rc.stepIdx);
    calls.push({
      gIdx: -1,
      isCompaction: true,
      reqId: rc.reqId,
      ts,
      model,
      pool,
      inTok: rc.inTok,
      cacheRead: rc.cacheRead,
      outTok: rc.outTok,
      thinkTok: rc.thinkTok,
      respTok: rc.respTok,
      total: rc.inTok + rc.cacheRead + rc.outTok,
      weighted: computeWeightedTokens(rc.inTok, rc.cacheRead, rc.outTok),
      billable: rc.inTok + rc.outTok,
      baseScenario: 'memory',
      subagentType: lineageState.firstSubagentType || ''
    });
    appended = true;
  }
  if (appended) {
    calls.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  }
}

export function compressReqIds(reqIds) {
  if (!reqIds || reqIds.length === 0) return null;
  const raw = Buffer.from(reqIds.join('\n'), 'utf8');
  return zlib.deflateSync(raw, { level: 3 });
}

export function decompressReqIds(buf) {
  if (!buf || buf.length === 0) return [];
  try {
    return zlib.inflateSync(buf).toString('utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Compact raw call list into pre-aggregated per-DB facts & hourly bins.
 * Side-question (/btw) DBs keep full calls so cross-DB reqId dedup runs cleanly at aggregate time.
 */
export function compactParsedDb(rawResult) {
  if (!rawResult || !rawResult.ok) return rawResult;
  const { calls = [], mtimeSec, trajMeta, dbId } = rawResult;
  const isSideQuestion = Number(trajMeta?.trajectoryType || 0) === 22;

  const uniqueReqIds = [];
  const seenReq = new Set();
  const dedupedCalls = [];
  for (const c of calls) {
    if (c.reqId) {
      if (seenReq.has(c.reqId)) continue;
      seenReq.add(c.reqId);
      uniqueReqIds.push(c.reqId);
    }
    dedupedCalls.push(c);
  }
  uniqueReqIds.sort();

  const reqIdsZ = compressReqIds(uniqueReqIds);
  let lastTs = 0;
  for (const c of dedupedCalls) {
    if (c.ts > lastTs) lastTs = c.ts;
  }

  if (isSideQuestion) {
    return {
      ok: true,
      dbId,
      mtimeSec,
      lastTs,
      callCount: dedupedCalls.length,
      isSideQuestion: true,
      trajMeta,
      reqIdsZ,
      facts: [],
      hours: [],
      sideCalls: dedupedCalls.map((c) => ({
        reqId: c.reqId || '',
        ts: c.ts || 0,
        model: c.model,
        pool: c.pool,
        inTok: c.inTok,
        cacheRead: c.cacheRead,
        outTok: c.outTok,
        thinkTok: c.thinkTok,
        respTok: c.respTok,
        total: c.total,
        weighted: c.weighted,
        billable: c.billable,
        baseScenario: c.baseScenario,
        subagentType: c.subagentType || ''
      }))
    };
  }

  const factMap = new Map();
  const hourMap = new Map();
  for (const c of dedupedCalls) {
    const ts = c.ts || mtimeSec;
    const date = toLocalDateString(ts);
    const hour = toLocalHour(ts);
    const fKey = `${date}\x00${c.model}\x00${c.pool}\x00${c.baseScenario}\x00${c.subagentType || ''}`;
    let f = factMap.get(fKey);
    if (!f) {
      f = {
        date,
        model: c.model,
        pool: c.pool,
        scenario: c.baseScenario,
        subagentType: c.subagentType || '',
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
      factMap.set(fKey, f);
    }
    f.calls += 1;
    f.inTok += c.inTok;
    f.cacheRead += c.cacheRead;
    f.outTok += c.outTok;
    f.thinkTok += c.thinkTok;
    f.respTok += c.respTok;
    f.total += c.total;
    f.weighted += c.weighted;
    f.billable += c.billable;

    const hKey = `${date}\x00${hour}`;
    let h = hourMap.get(hKey);
    if (!h) {
      h = { date, hour, calls: 0, weighted: 0, total: 0 };
      hourMap.set(hKey, h);
    }
    h.calls += 1;
    h.weighted += c.weighted;
    h.total += c.total;
  }

  return {
    ok: true,
    dbId,
    mtimeSec,
    lastTs,
    callCount: dedupedCalls.length,
    isSideQuestion: false,
    trajMeta,
    reqIdsZ,
    facts: [...factMap.values()],
    hours: [...hourMap.values()],
    sideCalls: null
  };
}

export function parseConversationDetailDb(DatabaseSync, dbPath, statInfo, prevIncEntry = null) {
  const dbId = path.basename(dbPath, '.db');
  try {
    return withReadOnlyDb(
      DatabaseSync,
      dbPath,
      { hasActiveWal: statInfo?.hasActiveWal, mtimeMs: statInfo?.mtimeMs, timeoutMs: 250, retries: 3 },
      (db) => {
        const fallbackSec = Math.floor((statInfo?.mtimeMs || Date.now()) / 1000);
        let trajParentId = '';
        let trajRootId = '';
        let trajWorkspaceUri = '';
        let trajProjectId = '';
        try {
          const mrow = db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get();
          if (mrow?.data) {
            const mf = parseProtoAll(mrow.data);
            trajParentId = fieldToStr(getField(mf, 5)).trim();
            trajRootId = fieldToStr(getField(mf, 6)).trim();
            trajWorkspaceUri = fieldToStr(getField(mf, 7)).trim();
            trajProjectId = fieldToStr(getField(mf, 18)).trim();
            if (!trajWorkspaceUri) {
              const wsField = getField(mf, 1);
              if (wsField?.buf) {
                const wsSub = parseProtoAll(wsField.buf);
                trajWorkspaceUri =
                  fieldToStr(getField(wsSub, 1)).trim() || fieldToStr(getField(wsSub, 2)).trim();
              }
            }
          }
        } catch {}

        let trajectoryType = 0;
        try {
          const tmRow = db.prepare('SELECT trajectory_type FROM trajectory_meta LIMIT 1').get();
          if (tmRow && tmRow.trajectory_type != null) {
            trajectoryType = Number(tmRow.trajectory_type) || 0;
          }
        } catch {}

        let forkParentId = '';
        let forkStepIdx = -1;
        try {
          const prefRows = db.prepare('SELECT idx, data FROM parent_references ORDER BY idx DESC').all();
          for (const pr of prefRows) {
            if (!pr?.data) continue;
            const pf = parseProtoAll(pr.data);
            const pCid = fieldToStr(getField(pf, 6)).trim();
            if (pCid && pCid !== dbId) {
              forkParentId = pCid;
              forkStepIdx = Number(getField(pf, 2)?.v ?? -1);
              break;
            }
          }
        } catch {}

        const isSideQuestion = trajectoryType === 22;

        let genCount = 0;
        let maxGenIdx = -1;
        try {
          const gmStat = db
            .prepare('SELECT COUNT(*) AS cnt, COALESCE(MAX(idx), -1) AS maxIdx FROM gen_metadata')
            .get();
          genCount = Number(gmStat?.cnt || 0);
          maxGenIdx = Number(gmStat?.maxIdx ?? -1);
        } catch {
          return {
            ok: true,
            dbId,
            mtimeSec: fallbackSec,
            trajMeta: {
              trajectoryType,
              forkParentId,
              firstForeignCascadeId: '',
              sideQuestionTitle: '',
              parentId: trajParentId,
              rootId: trajRootId,
              subagentType: '',
              workspaceUri: trajWorkspaceUri,
              projectId: trajProjectId
            },
            calls: [],
            _inc: null
          };
        }

        if (genCount === 0) {
          return {
            ok: true,
            dbId,
            mtimeSec: fallbackSec,
            trajMeta: {
              trajectoryType,
              forkParentId,
              firstForeignCascadeId: '',
              sideQuestionTitle: '',
              parentId: trajParentId,
              rootId: trajRootId,
              subagentType: '',
              workspaceUri: trajWorkspaceUri,
              projectId: trajProjectId
            },
            calls: [],
            _inc: null
          };
        }

        let stepCount = 0;
        let maxStepIdx = -1;
        let hasStepsTable = true;
        try {
          const stStat = db.prepare('SELECT COUNT(*) AS cnt, COALESCE(MAX(idx), -1) AS maxIdx FROM steps').get();
          stepCount = Number(stStat?.cnt || 0);
          maxStepIdx = Number(stStat?.maxIdx ?? -1);
        } catch {
          hasStepsTable = false;
        }

        const prevInc = prevIncEntry;
        const startStepIdx = prevInc ? Math.max(0, prevInc.maxStepIdx - 4) : 0;
        const startGenIdx = prevInc ? Math.max(0, prevInc.maxGenIdx - 1) : 0;
        let anchorValid = false;
        if (
          hasStepsTable &&
          prevInc &&
          Array.isArray(prevInc.calls) &&
          genCount >= prevInc.genCount &&
          maxGenIdx >= prevInc.maxGenIdx &&
          stepCount >= prevInc.stepCount &&
          maxStepIdx >= prevInc.maxStepIdx
        ) {
          if (startGenIdx > 0 && prevInc.anchorIdx >= 0) {
            const prefixCnt =
              db.prepare('SELECT COUNT(*) AS cnt FROM gen_metadata WHERE idx < ?').get(startGenIdx)?.cnt ?? -1;
            const aRow = db
              .prepare('SELECT length(data) AS len, hex(substr(data, 1, 24)) AS hex FROM gen_metadata WHERE idx = ?')
              .get(prevInc.anchorIdx);
            anchorValid = Boolean(
              prefixCnt === prevInc.frozenGenCount &&
                aRow &&
                aRow.len === prevInc.anchorLen &&
                aRow.hex === prevInc.anchorHex
            );
          } else {
            anchorValid = startGenIdx === 0;
          }
        }

        if (anchorValid) {
          const deltaSteps = db.prepare(`${STEPS_SELECT_BASE} WHERE idx >= ? ORDER BY idx ASC`).all(startStepIdx);
          const deltaGenRows = db
            .prepare('SELECT idx, data FROM gen_metadata WHERE idx >= ? ORDER BY idx ASC')
            .all(startGenIdx);
          const baseCalls = prevInc.calls.filter(
            (c) => typeof c.gIdx === 'number' && c.gIdx >= 0 && c.gIdx < startGenIdx
          );
          if (baseCalls.length + deltaGenRows.length <= genCount) {
            const stepTs = new Map(prevInc.stepTs);
            const stepByIdx = new Map(prevInc.stepByIdx);
            const compactionStepIndices = new Set(prevInc.compactionStepIndices);
            const rawCompactions = new Map(prevInc.rawCompactions || []);
            for (const k of [...stepTs.keys()]) if (k >= startStepIdx) stepTs.delete(k);
            for (const k of [...stepByIdx.keys()]) if (k >= startStepIdx) stepByIdx.delete(k);
            for (const k of [...compactionStepIndices]) if (k >= startStepIdx) compactionStepIndices.delete(k);
            for (const k of [...rawCompactions.keys()]) if (k >= startStepIdx) rawCompactions.delete(k);
            const planTimeline = prevInc.planTimeline.filter((p) => p.idx < startStepIdx);
            const lastPt = planTimeline.length > 0 ? planTimeline[planTimeline.length - 1] : null;
            const planCursor = {
              cur: lastPt
                ? {
                    orchestrator: Boolean(lastPt.orchestrator),
                    plannerEnum: lastPt.plannerEnum || 0,
                    execEnum: lastPt.execEnum || 0,
                    inPlanPhase: Boolean(lastPt.inPlanPhase)
                  }
                : { orchestrator: false, plannerEnum: 0, execEnum: 0, inPlanPhase: false }
            };
            let sideQuestionTitle = prevInc.sideQuestionTitle || '';
            for (const row of deltaSteps) {
              ingestStepRow(row, stepTs, stepByIdx, compactionStepIndices, planTimeline, planCursor, rawCompactions, {
                isSideQuestion,
                forkStepIdx
              });
              if (
                isSideQuestion &&
                !sideQuestionTitle &&
                row.step_type === 14 &&
                row.idx > forkStepIdx &&
                row.step_payload
              ) {
                sideQuestionTitle = extractUserStepPromptSnippet(row.step_payload);
              }
            }
            const lookupTs = resolveStepLookup(stepTs, fallbackSec);
            const lookupPlanState = resolvePlanStateLookup(planTimeline);
            const lineageState = {
              firstParentCascadeId: prevInc.firstParentCascadeId || '',
              firstRootCascadeId: prevInc.firstRootCascadeId || '',
              firstSubagentType: prevInc.firstSubagentType || '',
              firstForeignCascadeId: prevInc.firstForeignCascadeId || '',
              localEnumMap: new Map(prevInc.localEnumMap || []),
              lastMainModel: prevInc.lastMainModel || '',
              lastMainPool: prevInc.lastMainPool || ''
            };
            for (const row of deltaGenRows) {
              const c = parseGenMetadataRowToCall(row, {
                dbId,
                isSideQuestion,
                lookupTs,
                lookupPlanState,
                stepByIdx,
                compactionStepIndices,
                trajParentId,
                state: lineageState
              });
              if (c) baseCalls.push(c);
            }
            appendCompactionCalls(baseCalls, rawCompactions, { lookupTs, lineageState });
            const nextStartGenIdx = Math.max(0, maxGenIdx - 1);
            const nextFrozenCnt =
              nextStartGenIdx > 0
                ? db.prepare('SELECT COUNT(*) AS cnt FROM gen_metadata WHERE idx < ?').get(nextStartGenIdx)?.cnt ?? 0
                : 0;
            const nextFrozenRow =
              nextStartGenIdx > 0
                ? db
                    .prepare(
                      'SELECT idx, length(data) AS len, hex(substr(data, 1, 24)) AS hex FROM gen_metadata WHERE idx < ? ORDER BY idx DESC LIMIT 1'
                    )
                    .get(nextStartGenIdx)
                : null;
            return {
              ok: true,
              dbId,
              mtimeSec: fallbackSec,
              trajMeta: {
                trajectoryType,
                forkParentId,
                firstForeignCascadeId: lineageState.firstForeignCascadeId,
                sideQuestionTitle,
                parentId: trajParentId || lineageState.firstParentCascadeId,
                rootId: trajRootId || lineageState.firstRootCascadeId,
                subagentType: lineageState.firstSubagentType,
                workspaceUri: trajWorkspaceUri,
                projectId: trajProjectId
              },
              calls: baseCalls,
              _inc: {
                calls: baseCalls,
                genCount,
                maxGenIdx,
                stepCount,
                maxStepIdx,
                frozenGenCount: nextFrozenCnt,
                anchorIdx: nextFrozenRow ? nextFrozenRow.idx : -1,
                anchorLen: nextFrozenRow ? nextFrozenRow.len : 0,
                anchorHex: nextFrozenRow ? nextFrozenRow.hex : '',
                stepTs,
                stepByIdx,
                compactionStepIndices,
                rawCompactions,
                planTimeline,
                sideQuestionTitle,
                firstParentCascadeId: lineageState.firstParentCascadeId,
                firstRootCascadeId: lineageState.firstRootCascadeId,
                firstSubagentType: lineageState.firstSubagentType,
                firstForeignCascadeId: lineageState.firstForeignCascadeId,
                localEnumMap: lineageState.localEnumMap,
                lastMainModel: lineageState.lastMainModel,
                lastMainPool: lineageState.lastMainPool
              }
            };
          }
        }

        // Full scan of this DB
        const stepTs = new Map();
        const stepByIdx = new Map();
        const compactionStepIndices = new Set();
        const rawCompactions = new Map();
        const planTimeline = [];
        const planCursor = { cur: { orchestrator: false, plannerEnum: 0, execEnum: 0, inPlanPhase: false } };
        let sideQuestionTitle = '';

        if (hasStepsTable) {
          for (const row of db.prepare(`${STEPS_SELECT_BASE} ORDER BY idx ASC`).all()) {
            ingestStepRow(row, stepTs, stepByIdx, compactionStepIndices, planTimeline, planCursor, rawCompactions, {
              isSideQuestion,
              forkStepIdx
            });
            if (
              isSideQuestion &&
              !sideQuestionTitle &&
              row.step_type === 14 &&
              row.idx > forkStepIdx &&
              row.step_payload
            ) {
              sideQuestionTitle = extractUserStepPromptSnippet(row.step_payload);
            }
          }
        }
        const lookupTs = resolveStepLookup(stepTs, fallbackSec);
        const lookupPlanState = resolvePlanStateLookup(planTimeline);

        const calls = [];
        const lineageState = {
          firstParentCascadeId: '',
          firstRootCascadeId: '',
          firstSubagentType: '',
          firstForeignCascadeId: '',
          localEnumMap: new Map(),
          lastMainModel: '',
          lastMainPool: ''
        };
        const allGenRows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
        for (const row of allGenRows) {
          const c = parseGenMetadataRowToCall(row, {
            dbId,
            isSideQuestion,
            lookupTs,
            lookupPlanState,
            stepByIdx,
            compactionStepIndices,
            trajParentId,
            state: lineageState
          });
          if (c) calls.push(c);
        }
        appendCompactionCalls(calls, rawCompactions, { lookupTs, lineageState });

        const nextStartGenIdx = Math.max(0, maxGenIdx - 1);
        let fullFrozenCnt = 0;
        let lastFrozenGen = null;
        if (nextStartGenIdx > 0) {
          for (const row of allGenRows) {
            if (row.idx < nextStartGenIdx) {
              fullFrozenCnt += 1;
              lastFrozenGen = row;
            }
          }
        }
        const fullAnchorHex = lastFrozenGen?.data
          ? Buffer.from(lastFrozenGen.data.subarray(0, Math.min(24, lastFrozenGen.data.length)))
              .toString('hex')
              .toUpperCase()
          : '';

        return {
          ok: true,
          dbId,
          mtimeSec: fallbackSec,
          trajMeta: {
            trajectoryType,
            forkParentId,
            firstForeignCascadeId: lineageState.firstForeignCascadeId,
            sideQuestionTitle,
            parentId: trajParentId || lineageState.firstParentCascadeId,
            rootId: trajRootId || lineageState.firstRootCascadeId,
            subagentType: lineageState.firstSubagentType,
            workspaceUri: trajWorkspaceUri,
            projectId: trajProjectId
          },
          calls,
          _inc: {
            calls,
            genCount,
            maxGenIdx,
            stepCount,
            maxStepIdx,
            frozenGenCount: fullFrozenCnt,
            anchorIdx: lastFrozenGen ? lastFrozenGen.idx : -1,
            anchorLen: lastFrozenGen?.data ? lastFrozenGen.data.length : 0,
            anchorHex: fullAnchorHex,
            stepTs,
            stepByIdx,
            compactionStepIndices,
            rawCompactions,
            planTimeline,
            sideQuestionTitle,
            firstParentCascadeId: lineageState.firstParentCascadeId,
            firstRootCascadeId: lineageState.firstRootCascadeId,
            firstSubagentType: lineageState.firstSubagentType,
            firstForeignCascadeId: lineageState.firstForeignCascadeId,
            localEnumMap: lineageState.localEnumMap,
            lastMainModel: lineageState.lastMainModel,
            lastMainPool: lineageState.lastMainPool
          }
        };
      }
    );
  } catch (err) {
    return { ok: false, dbId, error: err?.message || String(err) };
  }
}
