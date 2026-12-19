/**
 * Ultra-fast AGY CLI native statusLine provider (`--statusline`).
 * Uses a 30s micro-snapshot JSON cache so repeated renders take < 3ms without opening SQLite.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildUsageReport,
  createTokenAnalyticsEngine,
  formatCompactTokens,
  formatUsd
} from '../engine/index.mjs';
import { toLocalDateString } from '../shared/format.mjs';

const SNAP_TTL_MS = 30_000;
const STDIN_TIMEOUT_MS = 40;

function ansi(code, text, color) {
  return color ? `\x1b[${code}m${text}\x1b[0m` : String(text);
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

function resolveSnapPath(dataDir) {
  const base =
    dataDir && String(dataDir).trim()
      ? path.resolve(String(dataDir).trim())
      : path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-token-analytics');
  return path.join(base, 'statusline-snap.json');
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

function writeSnapshotAtomic(snapPath, key, snap) {
  try {
    fs.mkdirSync(path.dirname(snapPath), { recursive: true });
    const tmp = `${snapPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ key, ts: Date.now(), snap }), 'utf8');
    fs.renameSync(tmp, snapPath);
  } catch {}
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

export function formatStatuslineOutput(snap, { width = 100, lines = 1, color = true, stdinMeta = null } = {}) {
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

  let line1;
  if (width >= 92) {
    line1 =
      `${ember('◆')} ${bold('Token')} ${dim(rangeLbl)} ${bold(eq)}` +
      ` ${dim('·')} API ${ember(apiStr)}` +
      ` ${dim('·')} Saved ${sage(savedStr)} ${dim(`(${cacheTxt} cache)`)}` +
      ` ${dim('·')} Today ${todayEq} ${dim(`(${todayUsd})`)}` +
      ` ${dim('·')} ${cyan(sp)}`;
  } else if (width >= 64) {
    line1 =
      `${ember('◆')} ${dim(rangeLbl)} ${bold(eq)}` +
      ` ${dim('(')}${ember(apiStr)} ${dim('·')} ${sage(`${cacheTxt}`)}${dim(' cache)')}` +
      ` ${dim('·')} Today ${todayEq} ${dim(`(${todayUsd})`)}` +
      ` ${dim('·')} ${cyan(sp)}`;
  } else {
    line1 =
      `${ember('◆')} ${dim(rangeLbl)} ${bold(eq)}` +
      ` ${dim('·')} ${ember(apiStr)}` +
      ` ${dim('·')} ${sage(cacheTxt)}` +
      ` ${dim('·')} ${cyan(sp.slice(-5))}`;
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

export async function runStatusline(opts) {
  const stdinMeta = await readStdinJsonQuick();
  const width = Number(stdinMeta?.terminal_width) || Number(opts.cols) || Number(process.stdout.columns) || 100;
  const days = opts.days || 30;
  const scope = opts.scope || 'all';
  const lines = Number(opts.lines) >= 2 ? 2 : 1;
  const color = !opts.noColor;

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
      writeSnapshotAtomic(snapPath, key, snap);
    } catch {
      process.stdout.write(ansi('2', '◆ Token analytics unavailable', color) + '\n');
      return;
    } finally {
      engine?.close();
    }
  }

  process.stdout.write(formatStatuslineOutput(snap, { width, lines, color, stdinMeta }) + '\n');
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
    'Inside AGY CLI, run:',
    `  /statusline ${cmd}`,
    '',
    'Or add to ~/.gemini/antigravity-cli/settings.json (keeps built-in quota & ctx):',
    json
  ].join('\n');
}
