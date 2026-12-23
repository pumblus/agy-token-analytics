/**
 * Safe, lock-free SQLite read-only IO & cross-platform path resolution.
 *
 * Key performance & correctness fix:
 * - Never folds a 0-byte `-wal` file's mtime into `sig` or `mtimeMs`.
 * - Opens idle DBs (no active WAL, untouched >3s) with `file://...?mode=ro&immutable=1`
 *   so SQLite neither takes locks nor mutates `-wal` mtimes on disk (~0.08ms/DB).
 * - Retries SQLITE_BUSY / SQLITE_LOCKED cleanly for actively written DBs.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const IMMUTABLE_IDLE_MS = 3000;
const RETRY_DELAYS_MS = [15, 45, 100];

const syncSleepBuf = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(syncSleepBuf, 0, 0, ms);
}

let cachedSqliteDatabaseSync = null;
let sqliteLoadAttempted = false;

export async function ensureSqliteDatabaseSync() {
  if (sqliteLoadAttempted) return cachedSqliteDatabaseSync;
  sqliteLoadAttempted = true;
  try {
    const mod = await import('node:sqlite');
    cachedSqliteDatabaseSync = mod?.DatabaseSync || null;
  } catch {
    cachedSqliteDatabaseSync = null;
  }
  return cachedSqliteDatabaseSync;
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function getFileMtimeSig(filePath) {
  try {
    const st = fs.statSync(filePath, { throwIfNoEntry: false });
    return st ? `${st.mtimeMs}:${st.size}` : '0:0';
  } catch {
    return '0:0';
  }
}

export function getDbStatByPath(dbPath, { hasWalFile } = {}) {
  try {
    const st = fs.statSync(dbPath, { throwIfNoEntry: false });
    if (!st) return null;
    const wst = hasWalFile === false ? null : fs.statSync(`${dbPath}-wal`, { throwIfNoEntry: false });
    const hasActiveWal = Boolean(wst && wst.size > 0);
    const walSig = hasActiveWal ? `${wst.mtimeMs}:${wst.size}` : '0:0';
    const mtimeMs = hasActiveWal ? Math.max(st.mtimeMs || 0, wst.mtimeMs || 0) : st.mtimeMs || 0;
    return {
      dbPath,
      mtimeMs,
      hasActiveWal,
      sig: `${st.mtimeMs}:${st.size}|${walSig}`
    };
  } catch {
    return null;
  }
}

export async function getDbStatByPathAsync(dbPath, { hasWalFile } = {}) {
  try {
    const st = await fs.promises.stat(dbPath);
    let wst = null;
    if (hasWalFile !== false) {
      try {
        wst = await fs.promises.stat(`${dbPath}-wal`);
      } catch {
        wst = null;
      }
    }
    const hasActiveWal = Boolean(wst && wst.size > 0);
    const walSig = hasActiveWal ? `${wst.mtimeMs}:${wst.size}` : '0:0';
    const mtimeMs = hasActiveWal ? Math.max(st.mtimeMs || 0, wst.mtimeMs || 0) : st.mtimeMs || 0;
    return {
      dbPath,
      mtimeMs,
      hasActiveWal,
      sig: `${st.mtimeMs}:${st.size}|${walSig}`
    };
  } catch {
    return null;
  }
}

function isBusyError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return (
    code === 'SQLITE_BUSY' ||
    code === 'SQLITE_LOCKED' ||
    /database is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(msg)
  );
}

export function withReadOnlyDb(DatabaseSync, dbPath, optsOrTimeout, fn) {
  const opts =
    typeof optsOrTimeout === 'number'
      ? { timeoutMs: optsOrTimeout, hasActiveWal: true, mtimeMs: Date.now() }
      : optsOrTimeout || {};
  const timeoutMs = Number(opts.timeoutMs) || 300;
  const retries = Number.isInteger(opts.retries) ? opts.retries : 3;
  const canImmutable =
    opts.hasActiveWal === false &&
    Number(opts.mtimeMs) > 0 &&
    Date.now() - Number(opts.mtimeMs) > IMMUTABLE_IDLE_MS;

  if (canImmutable) {
    let db;
    try {
      const uri = `${pathToFileURL(dbPath).href}?mode=ro&immutable=1`;
      db = new DatabaseSync(uri, { readOnly: true });
      return fn(db);
    } catch {
      // Fall back to standard readOnly open if immutable URI fails on any edge case.
    } finally {
      try {
        db?.close();
      } catch {}
    }
  }

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true, timeout: timeoutMs });
      return fn(db);
    } catch (err) {
      lastErr = err;
      if (attempt < retries && isBusyError(err)) {
        sleepSync(RETRY_DELAYS_MS[attempt] || 160);
        continue;
      }
      throw err;
    } finally {
      try {
        db?.close();
      } catch {}
    }
  }
  throw lastErr;
}

export function resolveDefaultDataDir() {
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-token-analytics');
}

export function resolveDefaultConfigPath(dataDir = '') {
  if (dataDir && String(dataDir).trim()) {
    return path.join(path.resolve(String(dataDir).trim()), 'config.json');
  }
  return path.join(os.homedir(), '.gemini', 'config', 'agy-token-analytics.json');
}

export function resolveConfigCandidates({ configPath = '', dataDir = '' } = {}) {
  const out = [];
  const push = (p) => {
    if (p && String(p).trim()) {
      const abs = path.resolve(String(p).trim());
      if (!out.includes(abs)) out.push(abs);
    }
  };
  if (configPath && String(configPath).trim()) {
    push(configPath);
  }
  if (dataDir && String(dataDir).trim()) {
    push(path.join(dataDir, 'config.json'));
  }
  push(path.join(os.homedir(), '.gemini', 'config', 'agy-token-analytics.json'));
  // Read-only legacy fallback for users migrating from antigravity-parchment-theme.
  push(path.join(os.homedir(), '.gemini', 'antigravity', 'theme-patch', 'user', 'config.json'));
  return out;
}

export function resolveWritableConfigPath({ configPath = '', dataDir = '' } = {}) {
  if (configPath && String(configPath).trim()) return path.resolve(String(configPath).trim());
  if (dataDir && String(dataDir).trim()) return path.join(path.resolve(String(dataDir).trim()), 'config.json');
  return path.join(os.homedir(), '.gemini', 'config', 'agy-token-analytics.json');
}

export function readMergedConfig(candidates = []) {
  let tokenPricing = null;
  let pricingSourcePath = '';
  let cliConversationsDir = '';
  for (const p of candidates) {
    const cfg = readJsonSafe(p, null);
    if (!cfg) continue;
    if (
      !tokenPricing &&
      cfg.tokenPricing &&
      typeof cfg.tokenPricing === 'object' &&
      !Array.isArray(cfg.tokenPricing)
    ) {
      tokenPricing = cfg.tokenPricing;
      pricingSourcePath = p;
    }
    if (!cliConversationsDir && typeof cfg.cliConversationsDir === 'string' && cfg.cliConversationsDir.trim()) {
      const raw = cfg.cliConversationsDir.trim();
      cliConversationsDir = raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw;
    }
  }
  return { tokenPricing, pricingSourcePath, cliConversationsDir };
}

export function resolveConversationsDir({ conversationsDir = '', channel = 'stable' } = {}) {
  if (conversationsDir && String(conversationsDir).trim()) {
    return path.resolve(String(conversationsDir).trim());
  }
  const subDir = channel === 'insiders' ? '.gemini/antigravity-insiders' : '.gemini/antigravity';
  return path.join(os.homedir(), subDir, 'conversations');
}

export function resolveCliConversationsDir({
  cliConversationsDir = '',
  configuredCliDir = '',
  conversationsDir = ''
} = {}) {
  if (cliConversationsDir && String(cliConversationsDir).trim()) {
    return path.resolve(String(cliConversationsDir).trim());
  }
  if (configuredCliDir && String(configuredCliDir).trim()) {
    return path.resolve(String(configuredCliDir).trim());
  }
  // When caller passes an explicit custom conversationsDir (e.g. unit test fixture) without explicit CLI dir, do not pull host CLI DBs.
  if (conversationsDir && String(conversationsDir).trim()) {
    return '';
  }
  return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'conversations');
}

export function resolveStores({
  conversationsDir = '',
  cliConversationsDir = '',
  configuredCliDir = '',
  channel = 'stable'
} = {}) {
  const appConvDir = resolveConversationsDir({ conversationsDir, channel });
  const rawCliConvDir = resolveCliConversationsDir({
    cliConversationsDir,
    configuredCliDir,
    conversationsDir
  });
  const cliConvDir =
    rawCliConvDir && path.resolve(rawCliConvDir) !== path.resolve(appConvDir) ? rawCliConvDir : '';
  const stores = [{ store: 'app', convDir: appConvDir }];
  if (cliConvDir) stores.push({ store: 'cli', convDir: cliConvDir });
  return stores;
}

export function normalizePath(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('file://')) {
    s = s.slice(7);
    try {
      s = decodeURIComponent(s);
    } catch {}
  }
  s = s.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s || '/';
}

const NORMALIZED_OS_TMP = normalizePath(os.tmpdir()).toLowerCase();

export function isTempPath(p) {
  if (!p) return false;
  const low = p.toLowerCase();
  if (NORMALIZED_OS_TMP.length > 1 && (low === NORMALIZED_OS_TMP || low.startsWith(`${NORMALIZED_OS_TMP}/`))) {
    return true;
  }
  return /^(?:\/private)?\/tmp(?:\/|$)|^\/var\/folders(?:\/|$)/i.test(low);
}

export function parseWorkspaceUrisList(workspaceUris) {
  if (!workspaceUris) return [];
  if (Array.isArray(workspaceUris)) return workspaceUris.map(normalizePath).filter(Boolean);
  const str = String(workspaceUris).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const arr = JSON.parse(str);
      if (Array.isArray(arr)) return arr.map(normalizePath).filter(Boolean);
    } catch {}
  }
  const decoded = normalizePath(str);
  return decoded ? [decoded] : [];
}

export function normalizeProjectInfo(workspaceUris, projectId = '') {
  const paths = parseWorkspaceUrisList(workspaceUris);
  const nonTemp = paths.find((p) => !isTempPath(p));
  const chosen = nonTemp || paths[0] || '';
  if (!chosen || (String(projectId || '').trim() === 'outside-of-project' && !nonTemp)) {
    return { key: '__none__', name: '未绑定项目', rawBasename: '未绑定项目', path: '', isTemp: false };
  }
  if (isTempPath(chosen)) {
    return { key: '__tmp__', name: '临时目录 (/tmp)', rawBasename: '临时目录 (/tmp)', path: '/tmp', isTemp: true };
  }
  const parts = chosen.split('/').filter(Boolean);
  const base = parts[parts.length - 1] || chosen;
  return { key: chosen.toLowerCase(), name: base, rawBasename: base, path: chosen, isTemp: false };
}

export function parseIsoSeconds(val) {
  if (!val) return 0;
  const str = String(val).trim();
  if (!str || str.startsWith('0001-01-01')) return 0;
  const ms = Date.parse(str.includes('T') ? str : str.replace(' ', 'T'));
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
}

export function writeFileAtomic(targetFile, content) {
  const dir = path.dirname(targetFile);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${targetFile}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmpFile, content, 'utf8');
    fs.renameSync(tmpFile, targetFile);
  } catch (err) {
    try {
      fs.unlinkSync(tmpFile);
    } catch {}
    throw err;
  }
}
