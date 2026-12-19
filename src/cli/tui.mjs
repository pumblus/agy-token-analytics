/**
 * Zero-dependency live interactive ANSI TUI (`--tui`).
 * Adapts automatically between:
 *   - Narrow split-pane sidebar (cols < 62, tuned for 36–46 col panes beside Agent View)
 *   - Wide full-screen telemetry view (cols >= 62)
 */

import readline from 'node:readline';
import { buildUsageReport, formatCompactTokens, formatUsd } from '../engine/index.mjs';
import { toLocalDateString } from '../shared/format.mjs';

const ANSI_RE = /\x1b\[[0-9;]*m/g;
const RANGES = [1, 7, 30, 90, 365];
const VIEWS = ['overview', 'models', 'projects', 'sessions', 'low_cache'];
const METRICS = ['weighted', 'cost', 'total', 'calls'];

function ansi(code, text, color) {
  return color ? `\x1b[${code}m${text}\x1b[0m` : String(text);
}

export function stripAnsi(str) {
  return String(str || '').replace(ANSI_RE, '');
}

function visWidth(str) {
  return [...stripAnsi(str)].length;
}

function truncVis(str, maxW) {
  if (maxW <= 0) return '';
  const plain = stripAnsi(str);
  const chars = [...plain];
  if (chars.length <= maxW) return str;
  if (maxW <= 1) return '…';
  return `${chars.slice(0, maxW - 1).join('')}…`;
}

function padVis(str, width, right = false) {
  const w = visWidth(str);
  if (w > width) return truncVis(str, width);
  const gap = ' '.repeat(Math.max(0, width - w));
  return right ? gap + str : str + gap;
}

function progressBar(fraction, width, color) {
  const clamped = Math.max(0, Math.min(1, Number(fraction) || 0));
  const filled = Math.round(clamped * width);
  const empty = Math.max(0, width - filled);
  return ansi('38;5;71', '█'.repeat(filled), color) + ansi('2', '░'.repeat(empty), color);
}

function sparkline(vals) {
  const ticks = '▁▂▃▄▅▆▇█';
  const max = Math.max(1, ...vals);
  return vals.map((v) => (v <= 0 ? '·' : ticks[Math.min(7, Math.floor((v / max) * 7.99))])).join('');
}

function metricValueStr(obj, metric) {
  if (!obj) return '0';
  if (metric === 'cost') return formatUsd(obj.costUsd || 0, { mode: 'cell' });
  if (metric === 'calls') return obj.calls >= 1000 ? `${(obj.calls / 1000).toFixed(1)}k` : String(obj.calls || 0);
  if (metric === 'total') return formatCompactTokens(obj.total || 0);
  return formatCompactTokens(obj.weighted || 0);
}

function buildDailySeries(payload, len) {
  const map = new Map((payload.dailySummary || []).map((d) => [d.date, d]));
  const end = new Date();
  end.setHours(0, 0, 0, 0);
  const out = [];
  for (let i = len - 1; i >= 0; i -= 1) {
    const d = new Date(end.getTime() - i * 86400_000);
    const key = toLocalDateString(Math.floor(d.getTime() / 1000));
    out.push(map.get(key) || { date: key, weighted: 0, total: 0, costUsd: 0, calls: 0 });
  }
  return out;
}

export function renderTuiFrame(payload, state, { cols = 42, rows = 28, color = true } = {}) {
  const safeCols = Math.max(28, Number(cols) || 42);
  const safeRows = Math.max(12, Number(rows) || 28);
  const dim = (s) => ansi('2', s, color);
  const bold = (s) => ansi('1', s, color);
  const ember = (s) => ansi('38;5;173', s, color);
  const sage = (s) => ansi('38;5;71', s, color);
  const cyan = (s) => ansi('38;5;74', s, color);
  const amber = (s) => ansi('38;5;179', s, color);

  const report = buildUsageReport(payload, {
    view: state.view === 'overview' ? 'overview' : state.view,
    days: state.days,
    scope: state.scope,
    metric: state.metric,
    limit: safeCols < 62 ? 10 : 12
  });
  const t = report.data.totals;
  const cacheRate = t.inTok + t.cacheRead > 0 ? t.cacheRead / (t.inTok + t.cacheRead) : null;
  const cachePct = cacheRate !== null ? `${(cacheRate * 100).toFixed(1)}%` : '--';
  const rangeLbl = state.days >= 365 ? 'ALL' : `${state.days}d`;
  const scopeLbl = state.scope.toUpperCase();
  const metricLbl = state.metric === 'weighted' ? 'EQ' : state.metric === 'cost' ? 'USD' : state.metric === 'total' ? 'TOT' : 'CALL';
  const hr = dim('─'.repeat(Math.max(10, safeCols)));

  const lines = [];

  if (safeCols < 62) {
    // ── NARROW SIDEBAR LAYOUT (tuned for 36–46 col split panes) ──
    const title = `${ember('◆')} ${bold('Token')} ${dim(`[${rangeLbl}·${scopeLbl}]`)}`;
    const msStr = dim(`${payload.elapsedMs}ms`);
    const gap = Math.max(1, safeCols - visWidth(title) - visWidth(msStr));
    lines.push(truncVis(`${title}${' '.repeat(gap)}${msStr}`, safeCols));
    lines.push(hr);

    // Compact KPIs
    lines.push(truncVis(`${dim('EQ')} ${bold(padVis(formatCompactTokens(t.weighted), 8))} ${dim('API')} ${ember(formatUsd(t.costUsd, { mode: 'pill' }))}`, safeCols));
    lines.push(truncVis(`${dim('SV')} ${sage(padVis(formatUsd(t.cacheSavedUsd, { mode: 'pill' }), 8))} ${dim('CL ')}${t.calls.toLocaleString('en-US')}`, safeCols));

    const barW = Math.max(6, Math.min(18, safeCols - 18));
    lines.push(truncVis(`${dim('CACHE')} ${progressBar(cacheRate ?? 0, barW, color)} ${cacheRate !== null && cacheRate < 0.8 ? amber(cachePct) : sage(cachePct)}`, safeCols));

    const d7 = buildDailySeries(payload, 7);
    const todayRec = d7[d7.length - 1];
    const sp = sparkline(d7.map((d) => (state.metric === 'cost' ? d.costUsd : d.weighted)));
    lines.push(truncVis(`${dim('7D')} ${cyan(sp)} ${dim('Today')} ${formatCompactTokens(todayRec.weighted)}`, safeCols));
    lines.push(hr);

    // Active section list
    const listBudget = Math.max(3, safeRows - lines.length - 3);
    const valW = 7;
    const nameW = Math.max(10, safeCols - valW - 2);
    const viewName = state.view.toUpperCase();
    lines.push(truncVis(`${bold(viewName)} ${dim(`(${metricLbl})`)}`, safeCols));

    const rowsData =
      state.view === 'projects'
        ? (report.data.projects || []).map((p) => [p.project, metricValueStr(p, state.metric)])
        : state.view === 'sessions' || state.view === 'low_cache'
          ? (report.data.sessions || []).map((s) => [s.title || s.id.slice(0, 8), metricValueStr(s, state.metric)])
          : (report.data.models || []).map((m) => [m.model, metricValueStr(m, state.metric)]);

    if (rowsData.length === 0) {
      lines.push(dim('  (no entries)'));
    } else {
      for (const [label, val] of rowsData.slice(0, listBudget)) {
        const cleanLbl = padVis(String(label || '').replace(/\s+/g, ' '), nameW);
        const cleanVal = padVis(val, valW, true);
        lines.push(truncVis(`${cleanLbl} ${bold(cleanVal)}`, safeCols));
      }
    }

    // Pad slightly to anchor footer near bottom
    while (lines.length < safeRows - 2) lines.push('');
    lines.push(hr);
    lines.push(truncVis(dim('1-5:rng tab:view a/d/c:src k:m r:ref q'), safeCols));
  } else {
    // ── WIDE TELEMETRY LAYOUT (cols >= 62) ──
    const hdrL = `${ember('◆')} ${bold('agy-token-analytics')} ${dim(`· ${rangeLbl} · ${scopeLbl} · ${metricLbl} · ${payload.stats.scannedDbs} DBs`)}`;
    const hdrR = dim(`${payload.elapsedMs}ms`);
    const gap = Math.max(1, safeCols - visWidth(hdrL) - visWidth(hdrR));
    lines.push(`${hdrL}${' '.repeat(gap)}${hdrR}`);
    lines.push(hr);

    // 4-col KPI bar
    const colW = Math.floor(safeCols / 4);
    lines.push(
      padVis(dim('EQUIV. COST'), colW) +
        padVis(dim('EST. API'), colW) +
        padVis(dim('CACHE SAVED'), colW) +
        padVis(dim('CACHE HIT'), colW)
    );
    lines.push(
      padVis(bold(formatCompactTokens(t.weighted)), colW) +
        padVis(ember(bold(formatUsd(t.costUsd, { mode: 'exact' }))), colW) +
        padVis(sage(bold(formatUsd(t.cacheSavedUsd, { mode: 'exact' }))), colW) +
        padVis(`${progressBar(cacheRate ?? 0, 10, color)} ${cachePct}`, colW)
    );

    const d14 = buildDailySeries(payload, 14);
    const sp14 = sparkline(d14.map((d) => (state.metric === 'cost' ? d.costUsd : d.weighted)));
    const todayRec = d14[d14.length - 1];
    lines.push(
      `${dim('14D')} ${cyan(sp14)}  ${dim('Today')} ${bold(formatCompactTokens(todayRec.weighted))} (${formatUsd(todayRec.costUsd, { mode: 'pill' })})  ${dim('Calls')} ${t.calls.toLocaleString('en-US')}`
    );
    lines.push(hr);

    const tabBar = VIEWS.map((v) =>
      v === state.view ? bold(ember(`[${v}]`)) : dim(` ${v} `)
    ).join('  ');
    lines.push(tabBar);
    lines.push('');

    const bodyBudget = Math.max(4, safeRows - lines.length - 3);
    if (state.view === 'overview') {
      const half = Math.floor((safeCols - 4) / 2);
      const mList = (report.data.models || []).slice(0, Math.min(8, bodyBudget - 1));
      const pList = (report.data.projects || []).slice(0, Math.min(8, bodyBudget - 1));
      lines.push(`${padVis(bold('TOP MODELS'), half)}    ${padVis(bold('TOP PROJECTS'), half)}`);
      const count = Math.max(mList.length, pList.length);
      for (let i = 0; i < count; i += 1) {
        const m = mList[i];
        const p = pList[i];
        const mTxt = m ? `${padVis(m.model, half - 15)} ${padVis(`${m.cacheRatePct ?? '--'}%`, 5, true)} ${padVis(metricValueStr(m, state.metric), 8, true)}` : '';
        const pTxt = p ? `${padVis(p.project, half - 15)} ${padVis(`${p.cacheRatePct ?? '--'}%`, 5, true)} ${padVis(metricValueStr(p, state.metric), 8, true)}` : '';
        lines.push(`${padVis(mTxt, half)}    ${padVis(pTxt, half)}`);
      }
    } else if (state.view === 'models') {
      lines.push(dim(`${padVis('MODEL', 30)} ${padVis('POOL', 8)} ${padVis('CALLS', 7, true)} ${padVis('CACHE', 7, true)} ${padVis('VALUE', 9, true)} ${padVis('API $', 9, true)} ${padVis('SAVED', 9, true)}`));
      for (const m of (report.data.models || []).slice(0, bodyBudget - 1)) {
        lines.push(`${padVis(m.model, 30)} ${padVis(m.pool, 8)} ${padVis(m.calls, 7, true)} ${padVis(`${m.cacheRatePct ?? '--'}%`, 7, true)} ${padVis(metricValueStr(m, state.metric), 9, true)} ${ember(padVis(formatUsd(m.costUsd, { mode: 'pill' }), 9, true))} ${sage(padVis(formatUsd(m.cacheSavedUsd, { mode: 'pill' }), 9, true))}`);
      }
    } else if (state.view === 'projects') {
      lines.push(dim(`${padVis('PROJECT', 34)} ${padVis('SESS', 6, true)} ${padVis('CALLS', 7, true)} ${padVis('CACHE', 7, true)} ${padVis('VALUE', 9, true)} ${padVis('API $', 9, true)}`));
      for (const p of (report.data.projects || []).slice(0, bodyBudget - 1)) {
        lines.push(`${padVis(p.project, 34)} ${padVis(p.sessionCount, 6, true)} ${padVis(p.calls, 7, true)} ${padVis(`${p.cacheRatePct ?? '--'}%`, 7, true)} ${padVis(metricValueStr(p, state.metric), 9, true)} ${ember(padVis(formatUsd(p.costUsd, { mode: 'pill' }), 9, true))}`);
      }
    } else {
      lines.push(dim(`${padVis('SESSION', 40)} ${padVis('PROJECT', 18)} ${padVis('CACHE', 7, true)} ${padVis('VALUE', 9, true)} ${padVis('API $', 8, true)}`));
      for (const s of (report.data.sessions || []).slice(0, bodyBudget - 1)) {
        const cr = `${s.cacheRatePct ?? '--'}%`;
        lines.push(`${padVis(s.title || s.id.slice(0, 8), 40)} ${padVis(s.project, 18)} ${s.lowCache ? amber(padVis(cr, 7, true)) : padVis(cr, 7, true)} ${padVis(metricValueStr(s, state.metric), 9, true)} ${ember(padVis(formatUsd(s.costUsd, { mode: 'pill' }), 8, true))}`);
      }
    }

    while (lines.length < safeRows - 2) lines.push('');
    lines.push(hr);
    lines.push(dim('1-5: range (1d/7d/30d/90d/all) · tab/o/m/p/s/l: views · a/d/c: scope · k: metric · r/R: refresh · q: quit'));
  }

  return lines.slice(0, safeRows).map((l) => truncVis(l, safeCols)).join('\n');
}

export async function runInteractiveTui(engine, opts) {
  const state = {
    view: VIEWS.includes(opts.view) ? opts.view : 'overview',
    days: RANGES.includes(opts.days) ? opts.days : 30,
    scope: ['all', 'app', 'cli'].includes(opts.scope) ? opts.scope : 'all',
    metric: METRICS.includes(opts.metric) ? opts.metric : 'weighted'
  };
  const color = !opts.noColor;

  if (opts.once) {
    const payload = await engine.queryTokenAnalytics({
      maxDays: state.days >= 365 ? 36500 : 365,
      force: opts.force,
      channel: opts.channel,
      scope: state.scope
    });
    const cols = Number(opts.cols) || process.stdout.columns || 100;
    const rows = process.stdout.rows || 28;
    process.stdout.write(`${renderTuiFrame(payload, state, { cols, rows, color })}\n`);
    return;
  }

  let latestPayload = await engine.queryTokenAnalytics({
    maxDays: 365,
    force: opts.force,
    channel: opts.channel,
    scope: state.scope
  });
  let lastRev = latestPayload.rev;
  let closed = false;

  const paint = () => {
    if (closed) return;
    const cols = Number(opts.cols) || process.stdout.columns || 80;
    const rows = process.stdout.rows || 28;
    const frame = renderTuiFrame(latestPayload, state, { cols, rows, color });
    process.stdout.write(`\x1b[H\x1b[2J${frame}`);
  };

  const refresh = async (force = false) => {
    if (closed) return;
    try {
      const next = await engine.queryTokenAnalytics({
        maxDays: state.days >= 365 ? 36500 : 365,
        force,
        channel: opts.channel,
        scope: state.scope
      });
      latestPayload = next;
      if (force || next.rev !== lastRev) {
        lastRev = next.rev;
        paint();
      }
    } catch {}
  };

  process.stdout.write('\x1b[?1049h\x1b[?25l');
  readline.emitKeypressEvents(process.stdin);
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.resume();

  let timer = null;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    if (process.stdin.isTTY) {
      try {
        process.stdin.setRawMode(false);
      } catch {}
    }
    process.stdin.pause();
    process.stdout.write('\x1b[?25h\x1b[?1049l');
    engine.close();
  };

  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });
  process.stdout.on('resize', paint);

  process.stdin.on('keypress', (_str, key) => {
    if (!key) return;
    if ((key.ctrl && key.name === 'c') || key.name === 'q') {
      cleanup();
      process.exit(0);
    }
    const ch = key.sequence;
    if (ch === '1') state.days = 1;
    else if (ch === '2') state.days = 7;
    else if (ch === '3') state.days = 30;
    else if (ch === '4') state.days = 90;
    else if (ch === '5') state.days = 365;
    else if (key.name === 'tab') {
      state.view = VIEWS[(VIEWS.indexOf(state.view) + 1) % VIEWS.length];
    } else if (ch === 'o') state.view = 'overview';
    else if (ch === 'm') state.view = 'models';
    else if (ch === 'p') state.view = 'projects';
    else if (ch === 's') state.view = 'sessions';
    else if (ch === 'l') state.view = 'low_cache';
    else if (ch === 'a') {
      state.scope = 'all';
      void refresh(false);
      return;
    } else if (ch === 'd') {
      state.scope = 'app';
      void refresh(false);
      return;
    } else if (ch === 'c') {
      state.scope = 'cli';
      void refresh(false);
      return;
    } else if (ch === 'k') {
      state.metric = METRICS[(METRICS.indexOf(state.metric) + 1) % METRICS.length];
    } else if (ch === 'r') {
      void refresh(true);
      return;
    } else if (ch === 'R') {
      void refresh('hard');
      return;
    } else {
      return;
    }
    paint();
  });

  paint();
  timer = setInterval(() => {
    void refresh(false);
  }, 1500);
  if (typeof timer.unref === 'function') timer.unref();
}
