/**
 * Shared model normalization, quota pool classification, and API cost catalog.
 * Single source of truth used by engine, worker, MCP server, CLI, and UI.
 */

export const ENGINE_VERSION = '0.2.1';
export const TA_CACHE_SCHEMA_REV = 10;
export const TA_HOT_WINDOW_MS = 7 * 86400 * 1000;

export const TA_MEM_FILE_RE =
  /(?:^|[\\/])MEMORY\.md$|[\\/]\.gemini[\\/]antigravity(?:-insiders|-cli)?[\\/]knowledge[\\/]|[\\/]memories[\\/]/i;

export const TA_SLUG_LABELS = Object.freeze({
  'gemini-pro-orchestrator': 'Orchestrator (Carbon)',
  'gemini-pro-orchestrator-neon': 'Orchestrator (Neon)',
  'gemini-pro-orchestrator-g1-pro': 'Orchestrator (Argon)',
  'gemini-pro-orchestrator-argon': 'Orchestrator (Argon)',
  'gemini-pro-orchestrator-carbon': 'Orchestrator (Carbon)',
  'gemini-flash-worker-agy': 'Gemini 4 Hydrogen (Orchestrator)',
  'gemini-4-hydrogen': 'Gemini 4 Hydrogen',
  'gemini-4-hydrogen-low': 'Gemini 4 Hydrogen (Low)',
  'gemini-4-hydrogen-medium': 'Gemini 4 Hydrogen (Medium)',
  'gemini-4-hydrogen-high': 'Gemini 4 Hydrogen (High)',
  'gemini-4-hydrogen-xhigh': 'Gemini 4 Hydrogen (Extra High)',
  'gemini-4-hydrogen-sonar': 'Gemini 4 Hydrogen (Sonar)',
  'gemini-4-hydrogen-tiered-high': 'Gemini 4 Hydrogen (High)',
  'gemini-4-hydrogen-tiered-xhigh': 'Gemini 4 Hydrogen (Extra High)',
  'gemini-4-argon': 'Gemini 4 Argon',
  'gemini-4-argon-b': 'Gemini 4 Argon (High)',
  'gemini-4-argon-low': 'Gemini 4 Argon (Low)',
  'gemini-4-argon-medium': 'Gemini 4 Argon (Medium)',
  'gemini-4-argon-high': 'Gemini 4 Argon (High)',
  'gemini-4-argon-trial': 'Gemini 4 Argon',
  'gemini-4-carbon': 'Gemini 4 Carbon',
  'gemini-4-carbon-low': 'Gemini 4 Carbon (Low)',
  'gemini-4-carbon-medium': 'Gemini 4 Carbon (Medium)',
  'gemini-4-carbon-high': 'Gemini 4 Carbon (High)',
  'gemini-4-neon': 'Gemini 4 Neon',
  'gemini-4-neon-low': 'Gemini 4 Neon (Low)',
  'gemini-4-neon-medium': 'Gemini 4 Neon (Medium)',
  'gemini-4-neon-high': 'Gemini 4 Neon (High)',
  'gemini-4-neon-control': 'Gemini 4 Neon (High)',
  'gemini-4-neon-xhigh': 'Gemini 4 Neon (XHigh)',
  'gemini-4-helium': 'Gemini Helium',
  'gemini-4-helium-low': 'Gemini Helium (Low)',
  'gemini-4-helium-medium': 'Gemini Helium (Medium)',
  'gemini-4-helium-high': 'Gemini Helium (High)',
  'gemini-4-helium-xhigh': 'Gemini Helium (Extra High)',
  'gemini-helium': 'Gemini Helium',
  'gemini-helium-low': 'Gemini Helium (Low)',
  'gemini-helium-medium': 'Gemini Helium (Medium)',
  'gemini-helium-high': 'Gemini Helium (High)',
  'gemini-helium-xhigh': 'Gemini Helium (Extra High)',
  'gemini-helium-tiered-high': 'Gemini Helium (High)',
  'gemini-helium-tiered-xhigh': 'Gemini Helium (Extra High)',
  'gemini-3.8-flash': 'Gemini 3.8 Flash',
  'gemini-3.8-flash-n': 'Gemini 3.8 Flash',
  'gemini-3.8-flash-low': 'Gemini 3.8 Flash (Low)',
  'gemini-3.8-flash-medium': 'Gemini 3.8 Flash (Medium)',
  'gemini-3.8-flash-high': 'Gemini 3.8 Flash (High)',
  'gemini-3.8-flash-tiered': 'Gemini 3.8 Flash',
  'gemini-3.7-flash': 'Gemini 3.7 Flash',
  'gemini-3.5-flash': 'Gemini 3.5 Flash',
  'gemini-3.5-flash-lite': 'Gemini 3.5 Flash Lite',
  'gemini-3-pro': 'Gemini 3 Pro',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'claude-sonnet-4-6': 'Claude Sonnet 4.6',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-sonnet-5-5-low': 'Claude Sonnet 5.5 (Low)',
  'claude-sonnet-5-5-medium': 'Claude Sonnet 5.5 (Medium)',
  'claude-sonnet-5-5-high': 'Claude Sonnet 5.5 (High)',
  'claude-opus-4-6': 'Claude Opus 4.6',
  'claude-opus-4-6-thinking': 'Claude Opus 4.6 (Thinking)',
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-opus-5-5-low': 'Claude Opus 5.5 (Low)',
  'claude-opus-5-5-medium': 'Claude Opus 5.5 (Medium)',
  'claude-opus-5-5-high': 'Claude Opus 5.5 (High)',
  'claude-opus-5-5-max': 'Claude Opus 5.5 (Max)',
  'gpt-oss-120b-medium': 'GPT-OSS 120B (Medium)',
  'gpt-oss-120b-maas': 'GPT-OSS 120B',
  'gpt-oss-20b-maas': 'GPT-OSS 20B'
});

export const TA_ENUM_ID_INFO = Object.freeze({
  342: { slug: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' },
  1198: { slug: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite' },
  1319: { slug: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (Medium)' },
  1322: { slug: 'gemini-3.8-flash-tiered', label: 'Gemini 3.8 Flash' },
  1401: { slug: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
  1402: { slug: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
  1403: { slug: 'claude-sonnet-5-5-low', label: 'Claude Sonnet 5.5 (Low)' },
  1404: { slug: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
  1405: { slug: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
  1417: { slug: 'gemini-4-argon', label: 'Gemini 4 Argon (High)' },
  1418: { slug: 'gemini-4-argon', label: 'Gemini 4 Argon (Medium)' },
  1419: { slug: 'gemini-4-argon', label: 'Gemini 4 Argon (Low)' },
  1427: { slug: 'gemini-4-carbon', label: 'Gemini 4 Carbon (High)' },
  1437: { slug: 'gemini-4-carbon', label: 'Gemini 4 Carbon (Medium)' },
  1438: { slug: 'gemini-4-carbon', label: 'Gemini 4 Carbon (Low)' },
  1525: { slug: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (High)' },
  1526: { slug: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Medium)' },
  1528: { slug: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Extra High)' },
  1530: { slug: 'gemini-4-hydrogen-tiered-high', label: 'Gemini 4 Hydrogen (High)' },
  1531: { slug: 'gemini-4-hydrogen-tiered-xhigh', label: 'Gemini 4 Hydrogen (Extra High)' },
  1532: { slug: 'gemini-4-neon', label: 'Gemini 4 Neon (High)' },
  1533: { slug: 'gemini-4-neon', label: 'Gemini 4 Neon (Medium)' },
  1535: { slug: 'gemini-4-neon', label: 'Gemini 4 Neon (XHigh)' },
  1537: { slug: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  1556: { slug: 'gemini-4-helium', label: 'Gemini Helium (High)' },
  1557: { slug: 'gemini-4-helium', label: 'Gemini Helium (Medium)' },
  1667: { slug: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
  1669: { slug: 'gemini-flash-worker-agy', label: 'Gemini 4 Hydrogen (Orchestrator)' }
});

export const DEFAULT_PRICING_TABLE = Object.freeze([
  { id: 'opus-5', label: 'Claude Opus 5.5', pool: 'Claude', in: 4.0, cache: 0.2, out: 20.0, approx: false },
  { id: 'opus-4', label: 'Claude Opus 4.x', pool: 'Claude', in: 5.0, cache: 0.5, out: 25.0, approx: false },
  { id: 'sonnet-5', label: 'Claude Sonnet 5.5', pool: 'Claude', in: 2.0, cache: 0.1, out: 10.0, approx: false },
  { id: 'sonnet-4', label: 'Claude Sonnet 4.x', pool: 'Claude', in: 3.0, cache: 0.3, out: 15.0, approx: false },
  { id: 'haiku-5', label: 'Claude Haiku 5.x', pool: 'Claude', in: 0.1, cache: 0.01, out: 0.5, approx: false },
  { id: 'haiku-4', label: 'Claude Haiku 4.x', pool: 'Claude', in: 1.0, cache: 0.1, out: 5.0, approx: false },
  { id: 'gpt-oss-120b', label: 'GPT-OSS 120B', pool: 'Claude', in: 0.15, cache: 0.04, out: 0.6, approx: false },
  { id: 'gpt-oss-20b', label: 'GPT-OSS 20B', pool: 'Claude', in: 0.075, cache: 0.02, out: 0.3, approx: false },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon / Argon', pool: 'Gemini', in: 4.0, cache: 0.2, out: 20.0, approx: false },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', pool: 'Gemini', in: 3.0, cache: 0.15, out: 15.0, approx: false },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen / Helium', pool: 'Gemini', in: 1.5, cache: 0.075, out: 7.5, approx: false },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', pool: 'Gemini', in: 0.75, cache: 0.075, out: 3.75, approx: false },
  { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash / Lite', pool: 'Gemini', in: 0.3, cache: 0.03, out: 2.5, approx: false },
  { id: 'gemini-3-pro', label: 'Gemini 3 / 3.1 Pro', pool: 'Gemini', in: 2.0, cache: 0.2, out: 12.0, approx: false },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', pool: 'Gemini', in: 1.25, cache: 0.125, out: 10.0, approx: false }
]);

export function canonicalizeGemini4ElementName(str) {
  return String(str || '').replace(
    /\bGemini\s+(Carbon|Neon|Hydrogen|Argon)\b/gi,
    (_, elem) => `Gemini 4 ${elem}`
  );
}

export function classifyModelPool({ label = '', slug = '', modelEnum = '', usedClaude = '', apiProvider = 0 } = {}) {
  const combined = `${label} ${slug} ${modelEnum}`.toLowerCase();
  if (combined.includes('argon')) return 'Argon';
  if (combined.includes('claude') || combined.includes('gpt')) return 'Claude';
  if (combined.includes('gemini') || combined.includes('orchestrator')) return 'Gemini';
  if (apiProvider === 26 || apiProvider === 31 || apiProvider === 32) return 'Claude';
  if (String(usedClaude).toLowerCase() === 'true') return 'Claude';
  return 'Gemini';
}

export function normalizeModelLabel({ label = '', slug = '', modelEnum = '', enumId = 0 } = {}) {
  const trimmedLabel = String(label || '').trim();
  if (trimmedLabel) return canonicalizeGemini4ElementName(trimmedLabel);
  const trimmedSlug = String(slug || '').trim();
  if (trimmedSlug) return TA_SLUG_LABELS[trimmedSlug] || trimmedSlug;
  if (modelEnum) return String(modelEnum).trim();
  if (enumId > 0 && TA_ENUM_ID_INFO[enumId]) {
    const info = TA_ENUM_ID_INFO[enumId];
    return info.label || TA_SLUG_LABELS[info.slug] || info.slug;
  }
  return `model-${enumId || 'unknown'}`;
}

export function formatOrchestratorModelLabel(label) {
  const trimmed = String(label || '').trim();
  if (!trimmed || /orchestrator/i.test(trimmed)) return trimmed;
  let core = trimmed.replace(/^Gemini\s+(?:4\s+|(?=(?:Carbon|Neon|Hydrogen|Argon|Helium)\b))/i, '');
  const parenMatch = core.match(/^(.+?)\s*\(([^()]+)\)$/);
  if (parenMatch) core = `${parenMatch[1].trim()} · ${parenMatch[2].trim()}`;
  return `Orchestrator (${core})`;
}

export function parseUserPricingEntries(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const out = [];
  for (const [k, v] of Object.entries(raw)) {
    const keyNorm = canonicalizeGemini4ElementName(String(k || '').trim()).toLowerCase();
    if (!keyNorm || !v) continue;
    const inR = Number(Array.isArray(v) ? v[0] : v.in ?? v.input);
    const cacheR = Number(Array.isArray(v) ? v[1] : v.cache ?? v.cacheRead);
    const outR = Number(Array.isArray(v) ? v[2] : v.out ?? v.output);
    if (Number.isFinite(inR) && Number.isFinite(outR)) {
      out.push({
        keyNorm,
        rate: {
          in: Math.max(0, inR),
          cache: Number.isFinite(cacheR) ? Math.max(0, cacheR) : Math.max(0, inR * 0.1),
          out: Math.max(0, outR),
          approx: Boolean(v.approx),
          custom: true
        }
      });
    }
  }
  return out;
}

export function resolveModelPricing(modelName, poolName, userPricingEntries = []) {
  const mRaw = String(modelName || '').trim();
  const pRaw = String(poolName || '').trim();
  const s = canonicalizeGemini4ElementName(mRaw).toLowerCase();

  if (Array.isArray(userPricingEntries) && userPricingEntries.length > 0) {
    for (const entry of userPricingEntries) {
      if (s === entry.keyNorm || s.includes(entry.keyNorm)) {
        return entry.rate;
      }
    }
  }

  if (s.includes('opus 5') || s.includes('opus-5')) {
    return { in: 4.0, cache: 0.2, out: 20.0, approx: false, custom: false };
  }
  if (s.includes('opus')) {
    return { in: 5.0, cache: 0.5, out: 25.0, approx: false, custom: false };
  }
  if (s.includes('sonnet 5') || s.includes('sonnet-5')) {
    return { in: 2.0, cache: 0.1, out: 10.0, approx: false, custom: false };
  }
  if (s.includes('sonnet')) {
    return { in: 3.0, cache: 0.3, out: 15.0, approx: false, custom: false };
  }
  if (s.includes('haiku 5') || s.includes('haiku-5')) {
    return { in: 0.1, cache: 0.01, out: 0.5, approx: false, custom: false };
  }
  if (s.includes('haiku')) {
    return { in: 1.0, cache: 0.1, out: 5.0, approx: false, custom: false };
  }
  if (s.includes('gpt-oss 120b') || s.includes('gpt-oss-120b')) {
    return { in: 0.15, cache: 0.04, out: 0.6, approx: false, custom: false };
  }
  if (s.includes('gpt-oss 20b') || s.includes('gpt-oss-20b') || s.includes('gpt-oss')) {
    return { in: 0.075, cache: 0.02, out: 0.3, approx: false, custom: false };
  }

  const orchestrated = s.includes('orchestrator');
  if (s.includes('hydrogen') || s.includes('helium')) {
    return { in: 1.5, cache: 0.075, out: 7.5, approx: orchestrated, custom: false };
  }
  if (s.includes('carbon') || s.includes('argon')) {
    return { in: 4.0, cache: 0.2, out: 20.0, approx: orchestrated, custom: false };
  }
  if (s.includes('neon')) {
    return { in: 3.0, cache: 0.15, out: 15.0, approx: orchestrated, custom: false };
  }
  if (s.includes('3.8 flash') || s.includes('3.8-flash')) {
    return { in: 0.75, cache: 0.075, out: 3.75, approx: false, custom: false };
  }
  if (s.includes('3.7 flash') || s.includes('3.7-flash') || s.includes('3.6 flash')) {
    return { in: 0.75, cache: 0.075, out: 3.75, approx: true, custom: false };
  }
  if (s.includes('flash lite') || s.includes('flash-lite') || s.includes('flash')) {
    return { in: 0.3, cache: 0.03, out: 2.5, approx: false, custom: false };
  }
  if (s.includes('2.5 pro') || s.includes('2.5-pro')) {
    return { in: 1.25, cache: 0.125, out: 10.0, approx: false, custom: false };
  }
  if (s.includes('3 pro') || s.includes('3.1 pro') || s.includes('3-pro') || s.includes('3.1-pro')) {
    return { in: 2.0, cache: 0.2, out: 12.0, approx: false, custom: false };
  }
  if (orchestrated || s.includes('gemini 4') || s.includes('gemini-4')) {
    return { in: 2.0, cache: 0.2, out: 12.0, approx: true, custom: false };
  }
  if (pRaw === 'Claude') {
    return { in: 2.0, cache: 0.1, out: 10.0, approx: true, custom: false };
  }
  return { in: 2.0, cache: 0.2, out: 12.0, approx: true, custom: false };
}

export function estimateFactCost(fact, userPricingEntries = []) {
  const rate = resolveModelPricing(fact?.model, fact?.pool, userPricingEntries);
  const inCostUsd = ((fact?.inTok || 0) / 1e6) * rate.in;
  const cacheCostUsd = ((fact?.cacheRead || 0) / 1e6) * rate.cache;
  const outCostUsd = ((fact?.outTok || 0) / 1e6) * rate.out;
  const cacheSavedUsd = ((fact?.cacheRead || 0) / 1e6) * Math.max(0, rate.in - rate.cache);
  return {
    inCostUsd,
    cacheCostUsd,
    outCostUsd,
    costUsd: inCostUsd + cacheCostUsd + outCostUsd,
    cacheSavedUsd,
    approx: Boolean(rate.approx),
    custom: Boolean(rate.custom),
    rate
  };
}

export function estimateCacheSavingsUsd(fact, userPricingEntries = []) {
  return estimateFactCost(fact, userPricingEntries).cacheSavedUsd;
}

export function getPricingCatalog(models = [], overrides = null) {
  const entries = parseUserPricingEntries(overrides);
  const seen = new Set();
  const rows = [];
  for (const m of models) {
    const name = typeof m === 'string' ? m : m?.model || m?.key || '';
    const pool = typeof m === 'string' ? classifyModelPool({ label: m }) : m?.pool || classifyModelPool({ label: name });
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const rate = resolveModelPricing(name, pool, entries);
    rows.push({
      model: name,
      pool,
      in: rate.in,
      cache: rate.cache,
      out: rate.out,
      approx: Boolean(rate.approx),
      custom: Boolean(rate.custom)
    });
  }
  return rows;
}
