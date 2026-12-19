/**
 * Ultra-fast AGY CLI native statusLine provider (`--statusline`).
 * - Uses a 30s micro-snapshot JSON cache for token metrics (< 3ms renders).
 * - Displays BOTH 5h and 7d (weekly) quota buckets directly from stdin.quota
 *   when present, with a non-blocking detached background refresh fallback
 *   (`quota-snap.json`, 90s TTL) via `agy usage --json` so it never blocks.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import {
  buildUsageReport,
  createTokenAnalyticsEngine,
  formatCompactTokens,
  formatUsd
} from '../engine/index.mjs';
import { toLocalDateString } from '../shared/format.mjs';

const execFileAsync = promisify(execFile);

const SNAP_TTL_MS = 30_000;
const QUOTA_TTL_MS = 90_000;
const QUOTA_FETCH_LOCK_MS = 20_000;
const STDIN_TIMEOUT_MS = 40;

function ansi(code, text, color) {
  return color ? `\x1b[${code}m${text}\x1b[0m` : String(text);
}

function colorPct(pct, text, color) {
  if (!color) return text;
  if (pct < 20) return ansi('38;5;167', text, true);
  if (pct < 50) return ansi('38;5;179', text, true);
  return ansi('38;5;71', text, true);
}

function readStdinJsonQuick() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve(null);
      return;
    }
    let settled = false;
    let buf = '';
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        process.stdin.removeListener('data', onData);
        process.stdin.removeListener('end', onEnd);
        process.stdin.pause();
      } catch {}
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), STDIN_TIMEOUT_MS);
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.length > 128 * 1024) finish(null);
    };
    const onEnd = () => {
      const trimmed = buf.trim();
      if (!trimmed) return finish(null);
      try {
        finish(JSON.parse(trimmed));
      } catch {
        finish(null);
      }
    };
    process.stdin.on('data', onData);
    process.stdin.on('end', onEnd);
    process.stdin.resume();
  });
}

function sparkline(vals) {
  const ticks = '▁▂▃▄▅▆▇█';
  const max = Math.max(1, ...vals);
  return vals.map((v) => (v <= 0 ? '·' : ticks[Math.min(7, Math.floor((v / max) * 7.99))])).join('');
}

function resolveDataDir(dataDir) {
  return dataDir && String(dataDir).trim()
    ? path.resolve(String(dataDir).trim())
    : path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-token-analytics');
}

function resolveSnapPath(dataDir) {
  return path.join(resolveDataDir(dataDir), 'statusline-snap.json');
}

function resolveQuotaSnapPath(dataDir) {
  return path.join(resolveDataDir(dataDir), 'quota-snap.json');
}

function readFreshSnapshot(snapPath, key, force) {
  if (force) return null;
  try {
    const raw = fs.readFileSync(snapPath, 'utf8');
    const obj = JSON.parse(raw);
    if (obj && obj.key === key && Date.now() - Number(obj.ts || 0) < SNAP_TTL_MS && obj.snap) {
      return obj.snap;
    }
  } catch {}
  return null;
}

function writeJsonAtomic(filePath, obj) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {}
}

export function formatResetCountdown(bucket) {
  if (!bucket || typeof bucket !== 'object') return '';
  const frac = Number(bucket.remaining_fraction);
  if (Number.isFinite(frac) && frac >= 0.995) return '';
  let secs = Number(bucket.reset_in_seconds);
  if (!Number.isFinite(secs) || secs <= 0) {
    const ts = bucket.reset_time ? Date.parse(String(bucket.reset_time)) : NaN;
    if (Number.isFinite(ts)) secs = (ts - Date.now()) / 1000;
  }
  if (!Number.isFinite(secs) || secs <= 0) return '';
  if (secs < 3600) return `${Math.max(1, Math.round(secs / 60))}m`;
  if (secs < 86400) return `${Math.round(secs / 3600)}h`;
  return `${Math.round(secs / 86400)}d`;
}

function normalizeBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  const frac = Number(bucket.remaining_fraction);
  if (!Number.isFinite(frac)) return null;
  const pct = Math.max(0, Math.min(100, Math.round(frac * 100)));
  return {
    pct,
    reset: formatResetCountdown(bucket)
  };
}

export function extractQuotaPair(quotaMap, modelHint = '') {
  const map = quotaMap && typeof quotaMap === 'object' ? quotaMap : null;
  const is3p = /claude|gpt/i.test(String(modelHint || ''));
  const group = is3p ? '3p' : 'gemini';
  if (!map) return { fiveH: null, weekly: null, group };

  let b5 = map[`${group}-5h`];
  let bw = map[`${group}-weekly`];
  if (!b5) {
    const k = Object.keys(map).find((key) => key.endsWith('-5h'));
    if (k) b5 = map[k];
  }
  if (!bw) {
    const k = Object.keys(map).find((key) => key.endsWith('-weekly'));
    if (k) bw = map[k];
  }
  return {
    fiveH: normalizeBucket(b5),
    weekly: normalizeBucket(bw),
    group
  };
}

function readQuotaCache(quotaPath) {
  try {
    const raw = fs.readFileSync(quotaPath, 'utf8');
    const obj = JSON.parse(raw);
    if (obj && obj.buckets && typeof obj.buckets === 'object') {
      return {
        fresh: Date.now() - Number(obj.ts || 0) < QUOTA_TTL_MS,
        buckets: obj.buckets
      };
    }
  } catch {}
  return { fresh: false, buckets: null };
}

function spawnQuotaRefreshDetached(cliEntryPath, dataDir) {
  const lockPath = `${resolveQuotaSnapPath(dataDir)}.fetching`;
  try {
    const st = fs.statSync(lockPath, { throwIfNoEntry: false });
    if (st && Date.now() - st.mtimeMs < QUOTA_FETCH_LOCK_MS) return;
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, String(process.pid), 'utf8');
  } catch {
    return;
  }
  try {
    const child = spawn(
      process.execPath,
      ['--no-warnings', cliEntryPath, '--refresh-quota-cache', `--data-dir=${resolveDataDir(dataDir)}`],
      { detached: true, stdio: 'ignore' }
    );
    child.unref();
  } catch {}
}

export async function refreshQuotaCache(dataDir) {
  const quotaPath = resolveQuotaSnapPath(dataDir);
  const lockPath = `${quotaPath}.fetching`;
  try {
    const { stdout } = await execFileAsync('agy', ['usage', '--json'], { timeout: 25_000, maxBuffer: 1024 * 1024 });
    const parsed = JSON.parse(stdout);
    const groups = parsed?.command?.data?.groups;
    if (!Array.isArray(groups)) return false;
    const buckets = {};
    for (const g of groups) {
      for (const b of g?.buckets || []) {
        if (b?.id && Number.isFinite(Number(b.remaining_fraction))) {
          buckets[b.id] = {
            remaining_fraction: Number(b.remaining_fraction),
            reset_time: b.reset_time || ''
          };
        }
      }
    }
    if (Object.keys(buckets).length > 0) {
      writeJsonAtomic(quotaPath, { ts: Date.now(), buckets });
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    try {
      fs.unlinkSync(lockPath);
    } catch {}
  }
}

function buildSnapshotFromPayload(payload, days, scope) {
  const rep = buildUsageReport(payload, { view: 'overview', days, scope, limit: 3 });
  const t = rep.data.totals;
  const cachePct = t.inTok + t.cacheRead > 0 ? Math.round((t.cacheRead / (t.inTok + t.cacheRead)) * 100) : null;
  const todayStr = toLocalDateString(Math.floor(Date.now() / 1000));
  const dailyMap = new Map((payload.dailySummary || []).map((d) => [d.date, d]));
  const todayRec = dailyMap.get(todayStr);

  const last7 = [];
  const end = new Date();
  end.setHours(0, 0, 0, 0);
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(end.getTime() - i * 86400_000);
    const key = toLocalDateString(Math.floor(d.getTime() / 1000));
    last7.push(dailyMap.get(key)?.weighted || 0);
  }

  return {
    days,
    scope,
    weighted: t.weighted || 0,
    total: t.total || 0,
    costUsd: t.costUsd || 0,
    cacheSavedUsd: t.cacheSavedUsd || 0,
    cachePct,
    calls: t.calls || 0,
    todayWeighted: todayRec?.weighted || 0,
    todayCostUsd: todayRec?.costUsd || 0,
    last7,
    topModel: rep.data.models?.[0]?.model || '',
    topModelShare:
      rep.data.models?.[0] && t.weighted > 0
        ? Math.round((rep.data.models[0].weighted / t.weighted) * 100)
        : 0
  };
}

function formatQuotaSegment(quotaPair, { showReset = true, color = true } = {}) {
  if (!quotaPair) return '';
  const dim = (s) => ansi('2', s, color);
  const parts = [];
  if (quotaPair.fiveH) {
    const rst = showReset && quotaPair.fiveH.reset ? dim(`(${quotaPair.fiveH.reset})`) : '';
    parts.push(`${dim('5h')} ${colorPct(quotaPair.fiveH.pct, `${quotaPair.fiveH.pct}%`, color)}${rst}`);
  }
  if (quotaPair.weekly) {
    const rst = showReset && quotaPair.weekly.reset ? dim(`(${quotaPair.weekly.reset})`) : '';
    parts.push(`${dim('7d')} ${colorPct(quotaPair.weekly.pct, `${quotaPair.weekly.pct}%`, color)}${rst}`);
  }
  return parts.join(` ${dim('·')} `);
}

export function formatStatuslineOutput(snap, { width = 100, lines = 1, color = true, stdinMeta = null, quotaPair = null } = {}) {
  const ember = (s) => ansi('38;5;173', s, color);
  const sage = (s) => ansi('38;5;71', s, color);
  const cyan = (s) => ansi('38;5;74', s, color);
  const dim = (s) => ansi('2', s, color);
  const bold = (s) => ansi('1', s, color);

  const rangeLbl = snap.days >= 365 ? 'All' : `${snap.days}d`;
  const eq = formatCompactTokens(snap.weighted);
  const apiStr = formatUsd(snap.costUsd, { mode: 'pill' });
  const savedStr = formatUsd(snap.cacheSavedUsd, { mode: 'pill' });
  const cacheTxt = snap.cachePct !== null ? `${snap.cachePct}%` : '--';
  const todayEq = formatCompactTokens(snap.todayWeighted);
  const todayUsd = formatUsd(snap.todayCostUsd, { mode: 'pill' });
  const sp = sparkline(snap.last7 || []);

  const showReset = width >= 74;
  const quotaSeg = formatQuotaSegment(quotaPair, { showReset, color });
  const prefix = quotaSeg ? `${ember('◆')} ${quotaSeg} ${dim('│')} ` : `${ember('◆')} `;

  let line1;
  if (width >= 104) {
    line1 =
      `${prefix}${dim(rangeLbl)} ${bold(eq)}` +
      ` ${dim('·')} API ${ember(apiStr)}` +
      ` ${dim('·')} Saved ${sage(savedStr)} ${dim(`(${cacheTxt} cache)`)}` +
      ` ${dim('·')} Today ${todayEq} ${dim(`(${todayUsd})`)}` +
      ` ${dim('·')} ${cyan(sp)}`;
  } else if (width >= 74) {
    line1 =
      `${prefix}${dim(rangeLbl)} ${bold(eq)}` +
      ` ${dim('(')}${ember(apiStr)} ${dim('·')} ${sage(cacheTxt)}${dim(')')}` +
      ` ${dim('·')} ${cyan(sp)}`;
  } else {
    line1 =
      `${prefix}${dim(rangeLbl)} ${bold(eq)} ${ember(apiStr)}` +
      (quotaSeg ? '' : ` ${dim('·')} ${sage(cacheTxt)} ${dim('·')} ${cyan(sp.slice(-5))}`);
  }

  if (lines >= 2) {
    const parts = [];
    if (snap.topModel) {
      parts.push(`Top: ${snap.topModel} (${snap.topModelShare}%)`);
    }
    const liveUsd = Number(stdinMeta?.cost?.total_usd);
    if (Number.isFinite(liveUsd) && liveUsd > 0) {
      parts.push(`Session ≈ ${formatUsd(liveUsd, { mode: 'exact' })}`);
    }
    const ctxPct = Number(stdinMeta?.context_window?.used_percentage);
    if (Number.isFinite(ctxPct) && ctxPct > 0) {
      parts.push(`Ctx ${Math.round(ctxPct)}%`);
    }
    if (parts.length > 0) {
      return `${line1}\n${dim(`  ${parts.join(' · ')}`)}`;
    }
  }
  return line1;
}

export async function runStatusline(opts, cliEntryPath = '') {
  const stdinMeta = await readStdinJsonQuick();
  const width = Number(stdinMeta?.terminal_width) || Number(opts.cols) || Number(process.stdout.columns) || 100;
  const days = opts.days || 30;
  const scope = opts.scope || 'all';
  const lines = Number(opts.lines) >= 2 ? 2 : 1;
  const color = !opts.noColor;

  // Dual quota resolution: stdin.quota first, merged with non-blocking quota-snap.json fallback
  const modelHint = stdinMeta?.model?.id || stdinMeta?.model?.display_name || '';
  const quotaPair = extractQuotaPair(stdinMeta?.quota, modelHint);
  const needsQuotaFallback = !quotaPair.fiveH || !quotaPair.weekly;
  const allowQuotaFetch =
    needsQuotaFallback &&
    process.env.AGY_TA_NO_QUOTA_FETCH !== '1' &&
    !opts.conversationsDir;

  const quotaPath = resolveQuotaSnapPath(opts.dataDir);
  if (needsQuotaFallback) {
    const cached = readQuotaCache(quotaPath);
    if (cached.buckets) {
      const fromCache = extractQuotaPair(cached.buckets, modelHint);
      if (!quotaPair.fiveH && fromCache.fiveH) quotaPair.fiveH = fromCache.fiveH;
      if (!quotaPair.weekly && fromCache.weekly) quotaPair.weekly = fromCache.weekly;
    }
    if (allowQuotaFetch && !cached.fresh && cliEntryPath) {
      spawnQuotaRefreshDetached(cliEntryPath, opts.dataDir);
    }
  }

  const snapPath = resolveSnapPath(opts.dataDir);
  const key = `${days}|${scope}|${opts.channel || 'stable'}|${opts.conversationsDir || ''}|${opts.cliConversationsDir || ''}`;

  let snap = readFreshSnapshot(snapPath, key, Boolean(opts.force));
  if (!snap) {
    let engine = null;
    try {
      engine = createTokenAnalyticsEngine({
        dataDir: opts.dataDir,
        conversationsDir: opts.conversationsDir,
        cliConversationsDir: opts.cliConversationsDir,
        channel: opts.channel,
        configPath: opts.configPath,
        enableWatch: false
      });
      const payload = await engine.queryTokenAnalytics({
        maxDays: days >= 365 ? 36500 : Math.max(30, days),
        force: Boolean(opts.force),
        channel: opts.channel,
        scope
      });
      snap = buildSnapshotFromPayload(payload, days, scope);
      writeJsonAtomic(snapPath, { key, ts: Date.now(), snap });
    } catch {
      process.stdout.write(ansi('2', '◆ Token analytics unavailable', color) + '\n');
      return;
    } finally {
      engine?.close();
    }
  }

  process.stdout.write(formatStatuslineOutput(snap, { width, lines, color, stdinMeta, quotaPair }) + '\n');
}

export function formatStatuslineSnippet(cliPath) {
  const cmd = `node ${cliPath} --statusline`;
  const json = JSON.stringify(
    {
      statusLine: {
        type: 'command',
        command: cmd,
        stack_with_default: true
      }
    },
    null,
    2
  );
  return [
    'Add to ~/.gemini/antigravity-cli/settings.json (keeps built-in ctx & quota):',
    json
  ].join('\n');
}
