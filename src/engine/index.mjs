/**
 * Token Analytics Engine v2 (Zero npm deps, pure Node >= 22.13).
 *
 * Performance & Reliability upgrades over v1:
 * - Zero-byte `-wal` mtime bug eliminated + `immutable=1` lock-free reads (~0.08ms/DB)
 * - Normalized SQLite WAL cache (`index.sqlite`) with O(changed) transactional writes
 * - Parallel `worker_threads` batch parsing when >= 16 DBs need scanning
 * - `fs.watch` dirty-path tracking with `.unref()` + 30s safety reconcile -> <1ms warm reads
 * - Shared single-source-of-truth pricing + custom `config.json` editing
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import {
  ENGINE_VERSION,
  TA_CACHE_SCHEMA_REV,
  getPricingCatalog,
  parseUserPricingEntries
} from '../shared/pricing.mjs';
import { normalizeDatesFilter, normalizeScope } from '../shared/format.mjs';
import { openCacheDb } from './cache-db.mjs';
import { compactParsedDb, parseConversationDetailDb } from './parser.mjs';
import { aggregateAnalytics } from './aggregate.mjs';
import {
  ensureSqliteDatabaseSync,
  getDbStatByPath,
  getDbStatByPathAsync,
  getFileMtimeSig,
  parseIsoSeconds,
  readJsonSafe,
  readMergedConfig,
  resolveConfigCandidates,
  resolveDefaultDataDir,
  resolveStores,
  resolveWritableConfigPath,
  withReadOnlyDb,
  writeFileAtomic
} from './sqlite-io.mjs';

export { ENGINE_VERSION, TA_CACHE_SCHEMA_REV };
export { buildAnalyticsSummary, buildUsageReport } from './report.mjs';
export { encodeWirePayload, decodeWirePayload, WIRE_VERSION } from '../shared/wire.mjs';
export {
  classifyModelPool,
  estimateFactCost,
  estimateCacheSavingsUsd,
  getPricingCatalog,
  normalizeModelLabel,
  parseUserPricingEntries,
  resolveModelPricing
} from '../shared/pricing.mjs';
export { formatCompactTokens, formatUsd } from '../shared/format.mjs';
export { parseProtoAll, parseProto } from './proto.mjs';
export {
  createPluginUpdater,
  compareSemver,
  RUNTIME_RELEASE_FILES,
  UPDATE_BUNDLE_ASSET,
  UPDATE_BUNDLE_SHA256_ASSET,
  extractBundleFiles,
  extractTarGzFiles
} from './updater.mjs';

const WORKER_THRESHOLD = process.platform === 'win32' ? 48 : 16;
const MAX_WORKERS = process.platform === 'win32' ? 4 : 6;
const STAT_CONCURRENCY = process.platform === 'win32' ? 16 : 24;
const RECONCILE_INTERVAL_MS = 60_000;
const HOT_INC_WINDOW_MS = 24 * 3600 * 1000;

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

function runWorkerChunk(workerUrl, items) {
  return new Promise((resolve) => {
    const worker = new Worker(workerUrl, { workerData: { items } });
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      worker.terminate().catch(() => {});
      resolve(val);
    };
    worker.once('message', (msg) => finish(msg));
    worker.once('error', (err) => finish({ ok: false, error: err?.message || String(err) }));
    worker.once('exit', (code) => {
      if (!settled && code !== 0) finish({ ok: false, error: `Worker exited with code ${code}` });
    });
  });
}

async function parseBatchWithWorkers(items, maxWorkers = MAX_WORKERS) {
  const cpuCount = os.cpus().length || 2;
  const workerCount = Math.min(maxWorkers, Math.max(2, cpuCount - 1), Math.ceil(items.length / 8));
  const chunkSize = Math.ceil(items.length / workerCount);
  const workerUrl = new URL('./worker.mjs', import.meta.url);
  const chunks = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  const responses = await Promise.all(chunks.map((chunk) => runWorkerChunk(workerUrl, chunk)));
  const merged = [];
  let workerFailed = false;
  for (const res of responses) {
    if (!res?.ok || !Array.isArray(res.results)) {
      workerFailed = true;
      break;
    }
    for (const r of res.results) merged.push(r);
  }
  return workerFailed ? null : merged;
}

export function createTokenAnalyticsEngine({
  dataDir = '',
  conversationsDir = '',
  cliConversationsDir = '',
  channel = 'stable',
  configPath = '',
  enableWatch = true
} = {}) {
  const resolvedDataDir =
    dataDir && String(dataDir).trim() ? path.resolve(String(dataDir).trim()) : resolveDefaultDataDir();
  const configCandidates = resolveConfigCandidates({ configPath, dataDir: resolvedDataDir });
  const writableConfigPath = resolveWritableConfigPath({ configPath, dataDir: resolvedDataDir });

  let cacheDb = null;
  let dbEntries = new Map(); // dbPath -> { dbPath, store, sig, mtimeMs, compact }
  const incCache = new Map(); // dbPath -> parser _inc state (hot <24h only)
  const summariesCache = new Map(); // sumPath -> { sig, map }
  let diskLoaded = false;
  let closed = false;

  // Watch state for <1ms warm reads
  const watchers = new Map(); // dir -> FSWatcher
  let watchActive = false;
  let dirtyPaths = new Set();
  let dirNeedsRescan = true;
  let summariesDirty = true;
  let pricingDirty = true;
  let lastReconcileMs = 0;
  let lastStoreDefsKey = '';
  let cachedStoreCounts = { all: 0, app: 0, cli: 0 };

  let lastConfigSig = '';
  let cachedConfig = { tokenPricing: null, pricingSourcePath: '', cliConversationsDir: '' };
  let cachedPricingEntries = [];

  const memoSnapshots = new Map(); // queryKey -> payload
  let inFlightPromise = null;

  function loadConfigIfNeeded(force = false) {
    const sig = configCandidates.map((p) => getFileMtimeSig(p)).join('|');
    if (!force && !pricingDirty && sig === lastConfigSig) {
      return { cfg: cachedConfig, entries: cachedPricingEntries };
    }
    lastConfigSig = sig;
    pricingDirty = false;
    cachedConfig = readMergedConfig(configCandidates);
    cachedPricingEntries = parseUserPricingEntries(cachedConfig.tokenPricing);
    memoSnapshots.clear();
    return { cfg: cachedConfig, entries: cachedPricingEntries };
  }

  function ensureCacheDb(DatabaseSync) {
    if (!cacheDb) {
      cacheDb = openCacheDb(DatabaseSync, resolvedDataDir);
    }
    return cacheDb;
  }

  function loadDiskCacheIfNeeded(DatabaseSync, force) {
    if (force === 'hard') {
      ensureCacheDb(DatabaseSync).clearAll();
      dbEntries.clear();
      incCache.clear();
      summariesCache.clear();
      memoSnapshots.clear();
      diskLoaded = true;
      dirNeedsRescan = true;
      summariesDirty = true;
      return;
    }
    if (diskLoaded) return;
    diskLoaded = true;
    try {
      dbEntries = ensureCacheDb(DatabaseSync).loadAll();
    } catch {
      dbEntries = new Map();
    }
  }

  function attachWatchers(storeDefs) {
    if (!enableWatch || closed) return;
    const desiredDirs = new Set();
    for (const def of storeDefs) {
      if (def.convDir && fs.existsSync(def.convDir)) {
        desiredDirs.add(def.convDir);
        const parent = path.dirname(def.convDir);
        if (fs.existsSync(parent)) desiredDirs.add(parent);
      }
    }
    for (const cfgPath of configCandidates) {
      const cfgDir = path.dirname(cfgPath);
      if (fs.existsSync(cfgDir)) desiredDirs.add(cfgDir);
    }

    for (const [dir, w] of watchers.entries()) {
      if (!desiredDirs.has(dir)) {
        try {
          w.close();
        } catch {}
        watchers.delete(dir);
      }
    }

    for (const dir of desiredDirs) {
      if (watchers.has(dir)) continue;
      try {
        const w = fs.watch(dir, { persistent: false }, (ev, filename) => {
          const name = filename ? String(filename) : '';
          if (!name) {
            dirNeedsRescan = true;
            summariesDirty = true;
            pricingDirty = true;
            return;
          }
          if (name.endsWith('.db') || name.endsWith('.db-wal')) {
            if (name.startsWith('conversation_summaries.db')) {
              summariesDirty = true;
            } else {
              const base = name.endsWith('-wal') ? name.slice(0, -4) : name;
              const fullPath = path.join(dir, base);
              dirtyPaths.add(fullPath);
              if (ev === 'rename' || !dbEntries.has(fullPath)) {
                dirNeedsRescan = true;
              }
            }
          } else if (name.endsWith('.json')) {
            pricingDirty = true;
          }
        });
        if (typeof w.unref === 'function') w.unref();
        w.on('error', () => {
          try {
            w.close();
          } catch {}
          watchers.delete(dir);
        });
        watchers.set(dir, w);
      } catch {
        // Ignore watch errors on unsupported FS; periodic reconcile handles correctness.
      }
    }
    watchActive = storeDefs.every((d) => !d.convDir || !fs.existsSync(d.convDir) || watchers.has(d.convDir));
  }

  function loadSummariesCached(DatabaseSync, summariesDbPath, force) {
    if (!summariesDbPath) return new Map();
    const sigInfo = getDbStatByPath(summariesDbPath);
    if (!sigInfo) return new Map();
    const cached = summariesCache.get(summariesDbPath);
    if (force !== 'hard' && cached && cached.sig === sigInfo.sig) return cached.map;
    try {
      const fresh = withReadOnlyDb(
        DatabaseSync,
        summariesDbPath,
        { hasActiveWal: sigInfo.hasActiveWal, mtimeMs: sigInfo.mtimeMs, timeoutMs: 250, retries: 3 },
        (db) => {
          const map = new Map();
          const rows = db
            .prepare(
              `SELECT conversation_id, title, workspace_uris, project_id, source, agent_name,
                      parent_conversation_id, nesting_depth, last_modified_time
               FROM conversation_summaries`
            )
            .all();
          for (const r of rows) {
            if (!r?.conversation_id) continue;
            map.set(r.conversation_id, {
              id: r.conversation_id,
              title: String(r.title || '').trim(),
              workspaceUris: String(r.workspace_uris || ''),
              projectId: String(r.project_id || ''),
              source: String(r.source || '') === 'CORTEX_TRAJECTORY_SOURCE_CLI' ? 'cli' : 'desktop',
              agentName: String(r.agent_name || '').trim(),
              parentId: String(r.parent_conversation_id || '').trim(),
              nestingDepth: Number(r.nesting_depth || 0) || 0,
              lastModifiedSec: parseIsoSeconds(r.last_modified_time)
            });
          }
          return map;
        }
      );
      summariesCache.set(summariesDbPath, { sig: sigInfo.sig, map: fresh });
      memoSnapshots.clear();
      return fresh;
    } catch {
      return cached ? cached.map : new Map();
    }
  }

  async function executeQuery({
    maxDays = 365,
    force = false,
    channel: reqChannel = channel,
    conversationsDir: reqConvDir = conversationsDir,
    cliConversationsDir: reqCliConvDir = cliConversationsDir,
    scope = 'all',
    dates = [],
    nowSec = Math.floor(Date.now() / 1000)
  } = {}) {
    const DatabaseSync = await ensureSqliteDatabaseSync();
    if (!DatabaseSync) {
      throw new Error('Node.js >= 22.13.0 with built-in node:sqlite is required for Token Analytics');
    }

    const t0 = performance.now();
    const normScope = normalizeScope(scope);
    const normDates = normalizeDatesFilter(dates);
    const { cfg, entries: userPricingEntries } = loadConfigIfNeeded(force === 'hard');

    const storeDefs = resolveStores({
      conversationsDir: reqConvDir,
      cliConversationsDir: reqCliConvDir,
      configuredCliDir: cfg.cliConversationsDir,
      channel: reqChannel
    });
    const storeDefsKey = storeDefs.map((s) => `${s.store}:${s.convDir}`).join('|');
    if (storeDefsKey !== lastStoreDefsKey) {
      lastStoreDefsKey = storeDefsKey;
      dirNeedsRescan = true;
      summariesDirty = true;
      memoSnapshots.clear();
    }

    const queryKey = `${storeDefsKey}|${maxDays}|${normScope}|${normDates.join(',')}|${lastConfigSig}`;
    const nowMs = Date.now();
    const needsReconcile = nowMs - lastReconcileMs > RECONCILE_INTERVAL_MS;

    // Ultra-fast watched memoized path (<1ms)
    if (
      !force &&
      diskLoaded &&
      watchActive &&
      dirtyPaths.size === 0 &&
      !dirNeedsRescan &&
      !summariesDirty &&
      !pricingDirty &&
      !needsReconcile &&
      memoSnapshots.has(queryKey)
    ) {
      const snap = memoSnapshots.get(queryKey);
      return {
        ...snap,
        elapsedMs: Number((performance.now() - t0).toFixed(2)),
        stats: {
          ...snap.stats,
          cacheHits: snap.stats.dbCount,
          cacheMisses: 0
        }
      };
    }

    loadDiskCacheIfNeeded(DatabaseSync, force);
    attachWatchers(storeDefs);

    const doFullDirScan = force === 'hard' || force === true || dirNeedsRescan || needsReconcile || !watchActive;
    const summariesByStore = new Map();
    const candidates = new Map(); // store\x00cid -> { dbPath, sigInfo, store }
    let storeCounts = { all: 0, app: 0, cli: 0 };

    if (doFullDirScan) {
      const activePaths = new Set();
      for (const def of storeDefs) {
        const exists = Boolean(def.convDir && fs.existsSync(def.convDir));
        const storeSums = exists
          ? loadSummariesCached(
              DatabaseSync,
              path.join(path.dirname(def.convDir), 'conversation_summaries.db'),
              force
            )
          : new Map();
        summariesByStore.set(def.store, storeSums);
        if (!exists) continue;
        let entries = [];
        try {
          entries = await fs.promises.readdir(def.convDir);
        } catch {}
        const dbNames = [];
        const walNames = new Set();
        for (const n of entries) {
          if (n.endsWith('.db-wal')) walNames.add(n);
          else if (n.endsWith('.db')) dbNames.push(n);
        }
        const statResults = await mapWithConcurrency(dbNames, STAT_CONCURRENCY, async (fileName) => {
          const dbPath = path.join(def.convDir, fileName);
          const sigInfo = await getDbStatByPathAsync(dbPath, { hasWalFile: walNames.has(`${fileName}-wal`) });
          return { fileName, dbPath, sigInfo };
        });
        for (const { fileName, dbPath, sigInfo } of statResults) {
          if (!sigInfo) continue;
          activePaths.add(dbPath);
          storeCounts[def.store] += 1;
          storeCounts.all += 1;
          if (normScope === 'all' || normScope === def.store) {
            const cid = fileName.slice(0, -3);
            candidates.set(`${def.store}\x00${cid}`, { dbPath, sigInfo, store: def.store });
          }
        }
      }

      // Prune deleted DBs inside managed store dirs
      const managedPrefixes = storeDefs
        .filter((d) => d.convDir)
        .map((d) => (d.convDir.endsWith(path.sep) ? d.convDir : `${d.convDir}${path.sep}`));
      const stalePaths = [];
      for (const oldPath of dbEntries.keys()) {
        if (managedPrefixes.some((p) => oldPath.startsWith(p)) && !activePaths.has(oldPath)) {
          stalePaths.push(oldPath);
          dbEntries.delete(oldPath);
          incCache.delete(oldPath);
        }
      }
      if (stalePaths.length > 0) {
        ensureCacheDb(DatabaseSync).deletePaths(stalePaths);
        memoSnapshots.clear();
      }
      cachedStoreCounts = storeCounts;
      lastReconcileMs = nowMs;
      dirNeedsRescan = false;
      summariesDirty = false;
      dirtyPaths.clear();
    } else {
      // Incremental watcher-driven pass: only stat dirty paths
      storeCounts = { ...cachedStoreCounts };
      for (const def of storeDefs) {
        const sumPath = path.join(path.dirname(def.convDir), 'conversation_summaries.db');
        if (summariesDirty) {
          summariesByStore.set(def.store, loadSummariesCached(DatabaseSync, sumPath, false));
        } else {
          summariesByStore.set(def.store, summariesCache.get(sumPath)?.map || new Map());
        }
      }
      summariesDirty = false;
      const toCheck = [...dirtyPaths];
      dirtyPaths.clear();
      for (const p of toCheck) {
        const st = getDbStatByPath(p);
        const owner = storeDefs.find((d) => p.startsWith(d.convDir + path.sep));
        if (!owner) continue;
        if (!st) {
          if (dbEntries.has(p)) {
            dbEntries.delete(p);
            incCache.delete(p);
            ensureCacheDb(DatabaseSync).deletePaths([p]);
            memoSnapshots.clear();
          }
          continue;
        }
        if (normScope === 'all' || normScope === owner.store) {
          const cid = path.basename(p, '.db');
          candidates.set(`${owner.store}\x00${cid}`, { dbPath: p, sigInfo: st, store: owner.store });
        }
      }
      // Populate remaining unchanged entries
      for (const entry of dbEntries.values()) {
        if (normScope !== 'all' && normScope !== entry.store) continue;
        const cid = entry.compact.dbId;
        const key = `${entry.store}\x00${cid}`;
        if (!candidates.has(key)) {
          candidates.set(key, { dbPath: entry.dbPath, sigInfo: null, store: entry.store });
        }
      }
    }

    // Partition hits vs misses
    const toParse = [];
    let cacheHits = 0;
    for (const { dbPath, sigInfo, store } of candidates.values()) {
      const existing = force !== 'hard' ? dbEntries.get(dbPath) : null;
      if (!sigInfo) {
        if (existing) cacheHits += 1;
        continue;
      }
      if (existing && existing.sig === sigInfo.sig) {
        cacheHits += 1;
        continue;
      }
      toParse.push({ dbPath, store, sigInfo });
    }

    const upserts = [];
    const failedDbs = [];
    let cacheMisses = toParse.length;

    if (toParse.length > 0) {
      // Split: DBs with hot in-memory incremental anchor OR modified within HOT_INC_WINDOW_MS (24h)
      // parse on main thread so `incCache` is populated immediately on first scan, making every
      // subsequent hot refresh a tiny delta query instead of a full DB re-read.
      const incItems = [];
      const batchItems = [];
      const hotCutoffMs = Date.now() - HOT_INC_WINDOW_MS;
      for (const item of toParse) {
        if (force !== 'hard' && (incCache.has(item.dbPath) || (item.sigInfo.mtimeMs || 0) >= hotCutoffMs)) {
          incItems.push(item);
        } else {
          batchItems.push(item);
        }
      }

      for (const item of incItems) {
        const raw = parseConversationDetailDb(DatabaseSync, item.dbPath, item.sigInfo, incCache.get(item.dbPath));
        if (raw.ok) {
          const compact = compactParsedDb(raw);
          const rec = {
            dbPath: item.dbPath,
            store: item.store,
            sig: item.sigInfo.sig,
            mtimeMs: item.sigInfo.mtimeMs || 0,
            compact
          };
          dbEntries.set(item.dbPath, rec);
          upserts.push(rec);
          if (raw._inc && Date.now() - (item.sigInfo.mtimeMs || 0) < HOT_INC_WINDOW_MS) {
            incCache.set(item.dbPath, raw._inc);
          } else {
            incCache.delete(item.dbPath);
          }
        } else if (dbEntries.has(item.dbPath)) {
          // Keep stale cached copy on transient read failure
        } else {
          failedDbs.push({ dbId: raw.dbId, error: raw.error });
        }
      }

      if (batchItems.length >= WORKER_THRESHOLD) {
        const workerResults = await parseBatchWithWorkers(batchItems);
        if (workerResults) {
          for (const res of workerResults) {
            if (res.ok) {
              const rec = {
                dbPath: res.dbPath,
                store: res.store,
                sig: res.sig,
                mtimeMs: res.mtimeMs,
                compact: res.compact
              };
              dbEntries.set(res.dbPath, rec);
              upserts.push(rec);
            } else if (!dbEntries.has(res.dbPath)) {
              failedDbs.push({ dbId: res.dbId, error: res.error });
            }
          }
        } else {
          // Fallback to single-thread parsing if worker threads fail
          for (const item of batchItems) {
            const raw = parseConversationDetailDb(DatabaseSync, item.dbPath, item.sigInfo, null);
            if (raw.ok) {
              const compact = compactParsedDb(raw);
              const rec = {
                dbPath: item.dbPath,
                store: item.store,
                sig: item.sigInfo.sig,
                mtimeMs: item.sigInfo.mtimeMs || 0,
                compact
              };
              dbEntries.set(item.dbPath, rec);
              upserts.push(rec);
              if (raw._inc && Date.now() - (item.sigInfo.mtimeMs || 0) < HOT_INC_WINDOW_MS) {
                incCache.set(item.dbPath, raw._inc);
              }
            } else if (!dbEntries.has(item.dbPath)) {
              failedDbs.push({ dbId: raw.dbId, error: raw.error });
            }
          }
        }
      } else {
        for (const item of batchItems) {
          const raw = parseConversationDetailDb(DatabaseSync, item.dbPath, item.sigInfo, null);
          if (raw.ok) {
            const compact = compactParsedDb(raw);
            const rec = {
              dbPath: item.dbPath,
              store: item.store,
              sig: item.sigInfo.sig,
              mtimeMs: item.sigInfo.mtimeMs || 0,
              compact
            };
            dbEntries.set(item.dbPath, rec);
            upserts.push(rec);
            if (raw._inc && Date.now() - (item.sigInfo.mtimeMs || 0) < HOT_INC_WINDOW_MS) {
              incCache.set(item.dbPath, raw._inc);
            }
          } else if (!dbEntries.has(item.dbPath)) {
            failedDbs.push({ dbId: raw.dbId, error: raw.error });
          }
        }
      }

      if (upserts.length > 0) {
        ensureCacheDb(DatabaseSync).upsertBatch(upserts);
        memoSnapshots.clear();
      }
    }

    const activeEntries = [];
    for (const def of storeDefs) {
      if (normScope !== 'all' && normScope !== def.store) continue;
      const prefix = def.convDir.endsWith(path.sep) ? def.convDir : `${def.convDir}${path.sep}`;
      for (const rec of dbEntries.values()) {
        if (rec.store === def.store && rec.dbPath.startsWith(prefix)) {
          activeEntries.push(rec);
        }
      }
    }

    const elapsedMs = performance.now() - t0;
    const payload = aggregateAnalytics({
      entries: activeEntries,
      summariesByStore,
      storeCounts,
      dbCount: activeEntries.length + failedDbs.length,
      failedCount: failedDbs.length,
      cacheHits,
      cacheMisses,
      elapsedMs,
      userPricingRaw: cfg.tokenPricing,
      userPricingEntries,
      pricingSourcePath: cfg.pricingSourcePath,
      maxDays,
      scope: normScope,
      dates: normDates,
      nowSec
    });

    memoSnapshots.set(queryKey, payload);
    if (memoSnapshots.size > 12) {
      const oldestKey = memoSnapshots.keys().next().value;
      memoSnapshots.delete(oldestKey);
    }
    return payload;
  }

  function queryTokenAnalytics(opts = {}) {
    const prev = inFlightPromise;
    const run = (async () => {
      if (prev) {
        try {
          await prev;
        } catch {}
      }
      return executeQuery(opts);
    })();
    inFlightPromise = run;
    run
      .finally(() => {
        if (inFlightPromise === run) inFlightPromise = null;
      })
      .catch(() => {});
    return run;
  }

  function getPricingConfig(models = []) {
    const { cfg } = loadConfigIfNeeded(false);
    return {
      hasCustomPricing: Boolean(cfg.tokenPricing && Object.keys(cfg.tokenPricing).length > 0),
      overrides: cfg.tokenPricing || null,
      sourcePath: cfg.pricingSourcePath || writableConfigPath,
      writablePath: writableConfigPath,
      catalog: getPricingCatalog(models, cfg.tokenPricing)
    };
  }

  function saveCustomPricing(rawOverrides) {
    if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides)) {
      throw new Error('Pricing overrides must be an object mapping model name to { in, cache, out }');
    }
    const existing = readJsonSafe(writableConfigPath, {}) || {};
    const nextMap = {};
    for (const [k, v] of Object.entries(rawOverrides)) {
      const key = String(k || '').trim();
      if (!key || v === null || v === undefined) continue;
      if (typeof v !== 'object' || Array.isArray(v)) {
        throw new Error(`Invalid pricing entry for "${key}"`);
      }
      const inR = Number(v.in ?? v.input);
      const cacheR = Number(v.cache ?? v.cacheRead);
      const outR = Number(v.out ?? v.output);
      if (!Number.isFinite(inR) || inR < 0 || !Number.isFinite(outR) || outR < 0) {
        throw new Error(`Pricing values for "${key}" must be finite non-negative numbers`);
      }
      nextMap[key] = {
        in: Number(inR.toFixed(6)),
        cache: Number.isFinite(cacheR) && cacheR >= 0 ? Number(cacheR.toFixed(6)) : Number((inR * 0.1).toFixed(6)),
        out: Number(outR.toFixed(6))
      };
    }

    const updated = { ...existing };
    if (Object.keys(nextMap).length === 0) {
      delete updated.tokenPricing;
    } else {
      updated.tokenPricing = nextMap;
    }
    writeFileAtomic(writableConfigPath, `${JSON.stringify(updated, null, 2)}\n`);
    pricingDirty = true;
    memoSnapshots.clear();
    loadConfigIfNeeded(true);
    return {
      hasCustomPricing: Object.keys(nextMap).length > 0,
      overrides: Object.keys(nextMap).length > 0 ? nextMap : null,
      writablePath: writableConfigPath
    };
  }

  function close() {
    closed = true;
    for (const w of watchers.values()) {
      try {
        w.close();
      } catch {}
    }
    watchers.clear();
    if (cacheDb) {
      cacheDb.close();
      cacheDb = null;
    }
  }

  return {
    dataDir: resolvedDataDir,
    cacheFile: path.join(resolvedDataDir, 'index.sqlite'),
    writableConfigPath,
    queryTokenAnalytics,
    getPricingConfig,
    saveCustomPricing,
    close
  };
}
