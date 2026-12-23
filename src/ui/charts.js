/**
 * Hand-crafted, zero-dependency inline SVG telemetry visualizations.
 */

import { formatCompactTokens, formatUsd } from '../shared/format.mjs';
import { SCENARIO_META, getHourlyMetricVal, getMetricVal, isEn, uiState } from './state.js';

export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function niceMax(raw) {
  if (!Number.isFinite(raw) || raw <= 0) return 10;
  const exp = Math.pow(10, Math.floor(Math.log10(raw)));
  const frac = raw / exp;
  if (frac <= 1) return exp;
  if (frac <= 2) return 2 * exp;
  if (frac <= 5) return 5 * exp;
  return 10 * exp;
}

function fmtAxisTick(val, metric) {
  if (val <= 0) return '0';
  if (metric === 'cost') return formatUsd(val, { mode: 'cell' });
  if (metric === 'calls') return val >= 1000 ? `${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k` : `${Math.round(val)}`;
  return formatCompactTokens(val);
}

/**
 * Primary Daily Trend SVG: Stacked bars + 7-day moving average polyline + crosshair hits.
 */
export function renderTrendSvg(days, metric = uiState.metric) {
  const W = 1080;
  const H = 212;
  const padL = 48;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const n = days.length;
  if (n === 0) return '<div class="ta-empty">No data</div>';

  const vals = days.map((d) => getMetricVal(d, metric));
  const rawMax = Math.max(0, ...vals);
  const yMax = metric === 'cost' ? Math.max(0.5, niceMax(rawMax * 1.08)) : niceMax(rawMax * 1.08 || 10);

  const gridLines = [];
  for (let i = 0; i <= 3; i += 1) {
    const frac = i / 3;
    const y = padT + plotH * (1 - frac);
    gridLines.push(
      `<line class="ta-gridline" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" />` +
        `<text class="ta-axis-lbl" x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${esc(fmtAxisTick(yMax * frac, metric))}</text>`
    );
  }

  const slotW = plotW / n;
  const barW = Math.max(2, Math.min(26, slotW * 0.68));
  const bars = [];
  const hits = [];
  const maPts = [];
  const xLabels = [];
  const labelEvery = n <= 10 ? 1 : n <= 20 ? 2 : n <= 35 ? 5 : n <= 70 ? 10 : Math.ceil(n / 8);

  for (let i = 0; i < n; i += 1) {
    const d = days[i];
    const v = vals[i];
    const cx = padL + slotW * i + slotW / 2;
    const bx = cx - barW / 2;
    const hTotal = v > 0 ? Math.max(2, (v / yMax) * plotH) : 0;
    const baseY = padT + plotH;

    if (hTotal > 0) {
      if (metric === 'cost') {
        bars.push(
          `<rect x="${bx.toFixed(1)}" y="${(baseY - hTotal).toFixed(1)}" width="${barW.toFixed(1)}" height="${hTotal.toFixed(1)}" rx="${Math.min(3, barW / 2).toFixed(1)}" fill="${d.selected ? 'var(--ta-ember-deep)' : 'var(--ta-ember)'}" />`
        );
      } else {
        const sumTok = Math.max(1, d.inTok + d.cacheRead + d.outTok);
        const resp = Math.max(0, d.outTok - d.thinkTok);
        const segs = [
          { v: d.inTok, fill: 'var(--ta-s-in)' },
          { v: d.cacheRead, fill: 'var(--ta-s-cache)' },
          { v: d.thinkTok, fill: 'var(--ta-s-think)' },
          { v: resp, fill: 'var(--ta-s-out)' }
        ];
        if (metric === 'billable') {
          const bSum = Math.max(1, d.inTok + d.outTok);
          segs[0] = { v: d.inTok / bSum, fill: 'var(--ta-s-in)' };
          segs[1] = { v: 0, fill: 'var(--ta-s-cache)' };
          segs[2] = { v: d.thinkTok / bSum, fill: 'var(--ta-s-think)' };
          segs[3] = { v: resp / bSum, fill: 'var(--ta-s-out)' };
        } else if (metric === 'weighted') {
          const wSum = Math.max(1, d.inTok + 0.1 * d.cacheRead + 6 * d.outTok);
          segs[0] = { v: d.inTok / wSum, fill: 'var(--ta-s-in)' };
          segs[1] = { v: (0.1 * d.cacheRead) / wSum, fill: 'var(--ta-s-cache)' };
          segs[2] = { v: (6 * d.thinkTok) / wSum, fill: 'var(--ta-s-think)' };
          segs[3] = { v: (6 * resp) / wSum, fill: 'var(--ta-s-out)' };
        } else {
          for (const s of segs) s.v /= sumTok;
        }
        let curY = baseY;
        const rx = Math.min(2.5, barW / 2);
        const nonZero = segs.filter((s) => s.v > 0.002);
        for (let si = 0; si < nonZero.length; si += 1) {
          const s = nonZero[si];
          const sh = si === nonZero.length - 1 ? Math.max(0.5, curY - (baseY - hTotal)) : hTotal * s.v;
          curY -= sh;
          bars.push(
            `<rect x="${bx.toFixed(1)}" y="${curY.toFixed(1)}" width="${barW.toFixed(1)}" height="${sh.toFixed(1)}"${si === nonZero.length - 1 ? ` rx="${rx.toFixed(1)}"` : ''} fill="${s.fill}" />`
          );
        }
      }
    }

    // 7-day trailing moving average
    const winStart = Math.max(0, i - 6);
    let winSum = 0;
    for (let j = winStart; j <= i; j += 1) winSum += vals[j];
    const ma = winSum / (i - winStart + 1);
    const maY = padT + plotH * (1 - Math.min(1, ma / yMax));
    maPts.push(`${cx.toFixed(1)},${maY.toFixed(1)}`);

    hits.push(
      `<rect class="ta-col-hit${d.selected ? ' is-selected' : ''}" x="${(padL + slotW * i).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH}" data-bar-date="${esc(d.date)}" data-tip-date="${esc(d.date)}" />`
    );

    if (i === n - 1 || i % labelEvery === 0) {
      if (i !== n - 1 && n - 1 - i < Math.ceil(labelEvery * 0.55)) continue;
      xLabels.push(
        `<text class="ta-axis-lbl" x="${cx.toFixed(1)}" y="${H - 7}" text-anchor="middle">${esc(d.date.slice(5))}</text>`
      );
    }
  }

  return (
    `<svg class="ta-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Daily usage trend">` +
    gridLines.join('') +
    bars.join('') +
    `<polyline class="ta-ma-line" points="${maPts.join(' ')}" />` +
    xLabels.join('') +
    hits.join('') +
    `</svg>`
  );
}

/**
 * Cache Efficiency Trend SVG (% line + area + 80% target line).
 */
export function renderCacheTrendSvg(days) {
  const W = 1080;
  const H = 212;
  const padL = 48;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const n = days.length;
  if (n === 0) return '<div class="ta-empty">No data</div>';

  const gridLines = [];
  for (const pct of [0, 50, 80, 100]) {
    const y = padT + plotH * (1 - pct / 100);
    gridLines.push(
      `<line class="${pct === 80 ? 'ta-threshold-line' : 'ta-gridline'}" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" />` +
        `<text class="ta-axis-lbl" x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${pct}%</text>`
    );
  }

  const slotW = plotW / n;
  const pts = [];
  const dots = [];
  const hits = [];
  const xLabels = [];
  const labelEvery = n <= 10 ? 1 : n <= 20 ? 2 : n <= 35 ? 5 : n <= 70 ? 10 : Math.ceil(n / 8);

  for (let i = 0; i < n; i += 1) {
    const d = days[i];
    const cx = padL + slotW * i + slotW / 2;
    if (d.cacheRate !== null) {
      const pct = Math.max(0, Math.min(100, d.cacheRate * 100));
      const y = padT + plotH * (1 - pct / 100);
      pts.push({ x: cx, y, pct, date: d.date });
      dots.push(
        `<circle cx="${cx.toFixed(1)}" cy="${y.toFixed(1)}" r="${d.selected ? 4.5 : n > 50 ? 2.1 : 3}" fill="${pct < 80 ? 'var(--ta-amber)' : 'var(--ta-sage)'}" />`
      );
    }
    hits.push(
      `<rect class="ta-col-hit${d.selected ? ' is-selected' : ''}" x="${(padL + slotW * i).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${plotH}" data-bar-date="${esc(d.date)}" data-tip-date="${esc(d.date)}" />`
    );
    if (i === n - 1 || i % labelEvery === 0) {
      if (i !== n - 1 && n - 1 - i < Math.ceil(labelEvery * 0.55)) continue;
      xLabels.push(
        `<text class="ta-axis-lbl" x="${cx.toFixed(1)}" y="${H - 7}" text-anchor="middle">${esc(d.date.slice(5))}</text>`
      );
    }
  }

  let lineHtml = '';
  let areaHtml = '';
  if (pts.length > 0) {
    const dLine = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    lineHtml = `<polyline class="ta-cache-line" points="${dLine}" />`;
    if (pts.length > 1) {
      const first = pts[0];
      const last = pts[pts.length - 1];
      const base = padT + plotH;
      areaHtml = `<polygon class="ta-cache-area" points="${first.x.toFixed(1)},${base} ${dLine} ${last.x.toFixed(1)},${base}" />`;
    }
  }

  return (
    `<svg class="ta-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Daily cache hit rate">` +
    gridLines.join('') +
    areaHtml +
    lineHtml +
    dots.join('') +
    xLabels.join('') +
    hits.join('') +
    `</svg>`
  );
}

/**
 * 24-Hour Circadian Rhythm SVG (follows active metric: calls / total / weighted).
 */
export function renderHourlySvg(hourlyBins, metric = uiState.metric) {
  const W = 288;
  const H = 130;
  const padL = 6;
  const padR = 6;
  const padT = 10;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const vals = hourlyBins.map((b) => getHourlyMetricVal(b, metric));
  const maxV = Math.max(1, ...vals);
  const peakIdx = vals.reduce((best, v, i) => (v > vals[best] ? i : best), 0);
  const peakVal = vals[peakIdx] || 0;
  const slotW = plotW / 24;
  const barW = slotW * 0.68;

  const bars = [];
  const labels = [];
  for (let i = 0; i < 24; i += 1) {
    const b = hourlyBins[i];
    const v = vals[i];
    const cx = padL + slotW * i + slotW / 2;
    const h = v > 0 ? Math.max(3, (v / maxV) * plotH) : 2;
    const y = padT + plotH - h;
    const isPeak = peakVal > 0 && i === peakIdx;
    bars.push(
      `<rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${v <= 0 ? 'var(--ta-hm-0)' : isPeak ? 'var(--ta-ember)' : 'var(--ta-cobalt)'}" fill-opacity="${v <= 0 ? '1' : isPeak ? '1' : '0.68'}" data-tip-hour="${b.hour}" style="cursor:default" />`
    );
    if (i % 6 === 0 || i === 23) {
      labels.push(
        `<text class="ta-axis-lbl" x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle">${String(i).padStart(2, '0')}</text>`
      );
    }
  }
  return (
    `<svg class="ta-hourly-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="24-hour rhythm">` +
    bars.join('') +
    labels.join('') +
    `</svg>`
  );
}

/**
 * Semi-circular Cache Efficiency Arc Gauge for KPI Card 2.
 */
export function renderCacheGaugeSvg(rate) {
  const pct = rate !== null ? Math.max(0, Math.min(1, rate)) : 0;
  const r = 24;
  const cx = 34;
  const cy = 34;
  const circ = Math.PI * r;
  const dash = circ * pct;
  const strokeColor = rate === null ? 'var(--ta-subtle)' : rate >= 0.8 ? 'var(--ta-sage)' : 'var(--ta-amber)';
  return (
    `<svg class="ta-gauge-svg" viewBox="0 0 68 40" aria-hidden="true">` +
    `<path d="M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}" fill="none" stroke="var(--ta-well)" stroke-width="6" stroke-linecap="round"/>` +
    `<path d="M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}" fill="none" stroke="${strokeColor}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${circ.toFixed(1)}"/>` +
    `</svg>`
  );
}

/**
 * Inline 14-day mini sparkline for KPI Card 3.
 */
export function renderMiniSparklineSvg(days, metric = uiState.metric) {
  const W = 180;
  const H = 28;
  const pad = 2;
  const n = days.length;
  if (n < 2) return '';
  const vals = days.map((d) => getMetricVal(d, metric));
  const max = Math.max(1e-6, ...vals);
  const pts = vals.map((v, i) => {
    const x = pad + ((W - pad * 2) * i) / (n - 1);
    const y = H - pad - (v / max) * (H - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const area = `${pad},${H - pad} ${pts.join(' ')} ${W - pad},${H - pad}`;
  return (
    `<svg class="ta-spark-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">` +
    `<polygon points="${area}" fill="var(--ta-ember)" fill-opacity="0.14"/>` +
    `<polyline points="${pts.join(' ')}" fill="none" stroke="var(--ta-ember)" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>` +
    `</svg>`
  );
}

/**
 * Scenario Donut Ring SVG.
 */
export function renderScenarioDonutSvg(scenarios, metric = uiState.metric) {
  const size = 86;
  const cx = size / 2;
  const cy = size / 2;
  const r = 32;
  const strokeW = 11;
  const circ = 2 * Math.PI * r;
  const total = Math.max(0, scenarios.reduce((a, s) => a + getMetricVal(s, metric), 0));
  if (total <= 0) {
    return `<svg class="ta-donut-svg" viewBox="0 0 ${size} ${size}"><circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--ta-well)" stroke-width="${strokeW}"/></svg>`;
  }

  let offset = 0;
  const arcs = [];
  for (const s of scenarios) {
    const val = getMetricVal(s, metric);
    if (val <= 0) continue;
    const frac = val / total;
    const len = frac * circ;
    const meta = SCENARIO_META[s.key] || { color: '#7c7a72' };
    const isSel = uiState.selectedScenario === s.key;
    const dimmed = uiState.selectedScenario && !isSel;
    arcs.push(
      `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${meta.color}" stroke-width="${isSel ? strokeW + 2.5 : strokeW}" stroke-dasharray="${Math.max(0.8, len - 1.2).toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" opacity="${dimmed ? 0.3 : 1}" data-scen-key="${esc(s.key)}" style="cursor:pointer"/>`
    );
    offset += len;
  }

  return (
    `<svg class="ta-donut-svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="Scenario distribution">` +
    arcs.join('') +
    `</svg>`
  );
}

/**
 * 26-Week Contribution Heatmap HTML.
 */
export function renderHeatmapHtml(heatmap, hasSelDates) {
  const en = isEn();
  const months = en
    ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    : ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
  const monthsHtml = [];
  const colsHtml = [];
  let lastM = -1;
  for (const wk of heatmap.weeks) {
    const first = wk.find(Boolean);
    let mTxt = '';
    if (first && first.month !== lastM) {
      lastM = first.month;
      mTxt = months[(first.month - 1) % 12];
    }
    monthsHtml.push(`<div class="ta-hm-mlbl">${mTxt}</div>`);
    const cells = wk.map((d) => {
      if (!d) return '<div class="ta-hm-pad"></div>';
      const cls = `ta-hm-cell${d.selected ? ' selected' : ''}${!d.inRange && !hasSelDates ? ' out-range' : ''}`;
      return `<div class="${cls}" data-lvl="${d.level}" data-hm-date="${esc(d.date)}" data-tip-date="${esc(d.date)}"></div>`;
    });
    colsHtml.push(`<div class="ta-hm-col">${cells.join('')}</div>`);
  }
  return (
    `<div class="ta-hm-scroll"><div class="ta-hm-table">` +
    `<div class="ta-hm-months">${monthsHtml.join('')}</div>` +
    `<div class="ta-hm-body">` +
    `<div class="ta-hm-days">${en ? '<span>Mon</span><span>Wed</span><span>Fri</span><span>Sun</span>' : '<span>一</span><span>三</span><span>五</span><span>日</span>'}</div>` +
    `<div class="ta-hm-grid">${colsHtml.join('')}</div>` +
    `</div></div></div>`
  );
}
