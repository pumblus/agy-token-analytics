/**
 * Shared formatting helpers for tokens, currency, dates, and relative times.
 */

export function formatCompactTokens(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e8) return `${Math.round(n / 1e6)}M`;
  if (n >= 1e6) return `${Number((n / 1e6).toFixed(1))}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return `${Math.round(n)}`;
}

export function formatUsd(usd, { mode = 'cell' } = {}) {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) {
    return mode === 'cell' ? '$0' : '$0.00';
  }
  if (usd < 0.01) return '<$0.01';
  if (mode === 'exact') {
    return `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (mode === 'pill') {
    if (usd >= 10000) return `$${(usd / 1000).toFixed(1)}k`;
    if (usd >= 1000) return `$${Math.round(usd).toLocaleString('en-US')}`;
    if (usd >= 100) return `$${Math.round(usd)}`;
    if (usd >= 10) return `$${usd.toFixed(1)}`;
    return `$${usd.toFixed(2)}`;
  }
  if (usd >= 1000) return `$${(usd / 1000).toFixed(usd >= 10000 ? 1 : 2).replace(/\.0+$/, '')}k`;
  if (usd >= 100) return `$${Math.round(usd)}`;
  if (usd >= 10) return `$${usd.toFixed(1)}`;
  return `$${usd.toFixed(2)}`;
}

export function toLocalDateString(tsSec) {
  const d = new Date((Number(tsSec) || 0) * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function toLocalHour(tsSec) {
  const d = new Date((Number(tsSec) || 0) * 1000);
  return d.getHours();
}

export function formatLastActive(tsSec, lang = 'zh') {
  if (!tsSec) return '--';
  const en = lang === 'en';
  const d = new Date(tsSec * 1000);
  const now = new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return en ? `Today ${hm}` : `今天 ${hm}`;
  if (d.toDateString() === new Date(now.getTime() - 86400000).toDateString()) {
    return en ? `Yesterday ${hm}` : `昨天 ${hm}`;
  }
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`;
}

export function normalizeScope(rawScope) {
  const s = String(rawScope || '').trim().toLowerCase();
  if (s === 'app' || s === 'cli') return s;
  return 'all';
}

export function normalizeDatesFilter(rawDates) {
  const seen = new Set();
  const push = (val) => {
    if (!val) return;
    if (Array.isArray(val) || val instanceof Set) {
      for (const item of val) push(item);
      return;
    }
    for (const part of String(val).split(',')) {
      const s = part.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) seen.add(s);
    }
  };
  push(rawDates);
  return [...seen].sort();
}

export function computeWeightedTokens(inTok, cacheRead, outTok) {
  return Math.round((inTok || 0) + 0.1 * (cacheRead || 0) + 6 * (outTok || 0));
}
