#!/usr/bin/env node
/**
 * Generate privacy-safe, high-DPI (2x) README screenshots using purely synthetic demo SQLite DBs.
 * Never reads any personal ~/.gemini/antigravity/ data.
 *
 * Outputs in assets/screenshots/:
 *   - dashboard-dark.png
 *   - dashboard-light.png
 *   - activity-heatmap.png
 *   - session-drawer.png
 *   - aux-pane.png
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'cli.mjs');
const OUT_DIR = path.join(ROOT, 'assets', 'screenshots');

function encodeVarint(n) {
  let v = BigInt(n);
  const out = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return Buffer.from(out);
}
const pbVarint = (f, v) => Buffer.concat([encodeVarint((f << 3) | 0), encodeVarint(v)]);
const pbBytes = (f, bOrS) => {
  const b = Buffer.isBuffer(bOrS) ? bOrS : Buffer.from(String(bOrS), 'utf8');
  return Buffer.concat([encodeVarint((f << 3) | 2), encodeVarint(b.length), b]);
};
const makeStepMeta = (ts, toolCall = null) => {
  const parts = [pbBytes(1, pbVarint(1, ts))];
  if (toolCall) parts.push(pbBytes(4, pbBytes(2, toolCall)));
  return Buffer.concat(parts);
};
const makeGenBlob = ({ slug, label, inTok, outTok, cacheRead, thinkTok = 0, stepIndices = [], kv = {} }) => {
  const up = [pbVarint(2, inTok), pbVarint(3, outTok), pbVarint(5, cacheRead)];
  if (thinkTok > 0) up.push(pbVarint(9, thinkTok));
  const cp = [pbBytes(4, Buffer.concat(up)), pbBytes(19, slug), pbBytes(21, label)];
  for (const [k, v] of Object.entries(kv)) cp.push(pbBytes(20, Buffer.concat([pbBytes(1, k), pbBytes(2, String(v))])));
  const top = [pbBytes(1, Buffer.concat(cp))];
  if (stepIndices.length) top.push(pbBytes(2, Buffer.concat(stepIndices.map(encodeVarint))));
  return Buffer.concat(top);
};

// Deterministic PRNG for repeatable, clean visual output
function mulberry32(seed) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function initConvSchema(db) {
  db.exec(`
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    CREATE TABLE trajectory_metadata_blob (data BLOB);
    CREATE TABLE trajectory_meta (trajectory_type INTEGER);
    CREATE TABLE parent_references (idx INTEGER PRIMARY KEY, data BLOB);
  `);
}

function initSumSchema(db) {
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT,
      workspace_uris TEXT,
      project_id TEXT,
      source TEXT,
      agent_name TEXT,
      parent_conversation_id TEXT,
      nesting_depth INTEGER,
      last_modified_time TEXT
    );
  `);
}

function buildSyntheticFixtures(baseDir) {
  const rand = mulberry32(20261219);
  const appRoot = path.join(baseDir, 'app');
  const cliRoot = path.join(baseDir, 'cli');
  const appConvs = path.join(appRoot, 'conversations');
  const cliConvs = path.join(cliRoot, 'conversations');
  fs.mkdirSync(appConvs, { recursive: true });
  fs.mkdirSync(cliConvs, { recursive: true });

  const appSum = new DatabaseSync(path.join(appRoot, 'conversation_summaries.db'));
  const cliSum = new DatabaseSync(path.join(cliRoot, 'conversation_summaries.db'));
  initSumSchema(appSum);
  initSumSchema(cliSum);

  const projects = [
    'acme-platform',
    'vector-search',
    'design-system',
    'cli-runtime',
    'edge-gateway',
    'docs-engine'
  ];
  const models = [
    { slug: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', weight: 32, cacheBase: 0.92 },
    { slug: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)', weight: 20, cacheBase: 0.90 },
    { slug: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)', weight: 18, cacheBase: 0.93 },
    { slug: 'gemini-helium-high', label: 'Gemini Helium (High)', weight: 10, cacheBase: 0.91 },
    { slug: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)', weight: 9, cacheBase: 0.88 },
    { slug: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)', weight: 6, cacheBase: 0.86 },
    { slug: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', weight: 5, cacheBase: 0.95 }
  ];
  const titles = [
    'Optimize WAL cache checkpointing',
    'Redesign billing dashboard charts',
    'Implement hybrid vector reranker',
    'Refactor CLI streaming parser',
    'Add OpenTelemetry span exporter',
    'Audit prompt cache hit regressions',
    'Build responsive drawer transitions',
    'Migrate auth middleware to ESM',
    'Draft API rate-limiting RFC',
    'Tune worker-thread batch sizing',
    'Fix dark theme border contrast',
    'Benchmark cold SQLite scan latency',
    'Consolidate shared pricing catalog',
    'Ship zero-dep Markdown table formatter',
    'Review edge TLS termination config',
    'Add keyboard navigation shortcuts'
  ];
  const subRoles = ['research', 'reviewer', 'tester'];

  const pickModel = () => {
    const r = rand() * 100;
    let acc = 0;
    for (const m of models) {
      acc += m.weight;
      if (r <= acc) return m;
    }
    return models[0];
  };

  const now = new Date();
  now.setHours(16, 0, 0, 0);
  let reqSeq = 1;
  let dbSeq = 1;
  const hourWeights = [1, 1, 0, 0, 0, 0, 1, 2, 5, 8, 9, 7, 5, 6, 9, 10, 11, 8, 5, 4, 3, 4, 3, 2];
  const pickHour = () => {
    const total = hourWeights.reduce((a, b) => a + b, 0);
    let r = rand() * total;
    for (let h = 0; h < 24; h += 1) {
      r -= hourWeights[h];
      if (r <= 0) return h;
    }
    return 14;
  };

  const addConv = ({ isCli, project, title, dayOffset, calls, forceLowCache = false, parentId = '', agentName = '', isSideQ = false }) => {
    const id = `${isCli ? 'c' : 'a'}0000000-0000-4000-8000-${String(dbSeq++).padStart(12, '0')}`;
    const convDir = isCli ? cliConvs : appConvs;
    const sumDb = isCli ? cliSum : appSum;
    const db = new DatabaseSync(path.join(convDir, `${id}.db`));
    initConvSchema(db);
    db.prepare('INSERT INTO trajectory_meta VALUES (?)').run(isSideQ ? 22 : 1);
    const wsUri = `file:///workspace/${project}`;
    const tmParts = [pbBytes(7, wsUri)];
    if (parentId && !isSideQ) tmParts.push(pbBytes(5, parentId));
    db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?)').run(Buffer.concat(tmParts));
    if (isSideQ && parentId) {
      db.prepare('INSERT INTO parent_references VALUES (0, ?)').run(Buffer.concat([pbVarint(2, 0), pbBytes(6, parentId)]));
    }

    const baseDate = new Date(now.getTime() - dayOffset * 86400_000);
    const baseHour = pickHour();
    baseDate.setHours(baseHour, Math.floor(rand() * 50), 0, 0);
    let lastTs = Math.floor(baseDate.getTime() / 1000);

    for (let i = 0; i < calls; i += 1) {
      const ts = lastTs + i * (18 + Math.floor(rand() * 40));
      const m = pickModel();
      const stepType = isSideQ ? 15 : i === calls - 1 && rand() < 0.08 ? 23 : rand() < 0.62 ? 132 : 15;
      if (stepType === 23) {
        const meta = Buffer.concat([
          pbBytes(1, pbVarint(1, ts)),
          pbBytes(9, Buffer.concat([pbVarint(1, 1532), pbVarint(2, 6500), pbVarint(3, 1800), pbVarint(5, 42000), pbVarint(6, 1), pbBytes(7, `req-${reqSeq++}`)]))
        ]);
        db.prepare('INSERT INTO steps VALUES (?, 23, ?, NULL)').run(i, meta);
      } else if (stepType === 132) {
        db.prepare('INSERT INTO steps VALUES (?, 132, ?, NULL)').run(i, makeStepMeta(ts, 'read_file'));
      } else {
        db.prepare('INSERT INTO steps VALUES (?, 15, ?, NULL)').run(i, makeStepMeta(ts));
      }

      const rawIn = 8000 + Math.floor(rand() * 24000);
      const cacheFrac = forceLowCache ? 0.52 + rand() * 0.16 : Math.max(0.75, Math.min(0.97, m.cacheBase + (rand() - 0.5) * 0.08));
      const cacheRead = Math.round((rawIn * cacheFrac) / Math.max(0.05, 1 - cacheFrac) * 0.35);
      const inTok = forceLowCache ? Math.round(rawIn * 1.8) : Math.round(rawIn * 0.45);
      const outTok = 700 + Math.floor(rand() * 2400);
      const thinkTok = Math.round(outTok * (0.25 + rand() * 0.35));

      db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(
        i,
        makeGenBlob({
          slug: m.slug,
          label: m.label,
          inTok,
          outTok,
          cacheRead,
          thinkTok,
          stepIndices: [i],
          kv: {
            cascade_id: id,
            request_id: `req-${reqSeq++}`,
            ...(agentName ? { subagent_type: agentName } : {}),
            ...(parentId && !isSideQ ? { parent_cascade_id: parentId } : {})
          }
        })
      );
      lastTs = ts;
    }
    db.close();

    sumDb
      .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        id,
        title,
        JSON.stringify([wsUri]),
        project,
        isCli ? 'CORTEX_TRAJECTORY_SOURCE_CLI' : 'CORTEX_TRAJECTORY_SOURCE_DESKTOP',
        agentName,
        isSideQ ? '' : parentId,
        parentId && !isSideQ ? 1 : 0,
        new Date(lastTs * 1000).toISOString()
      );
    return id;
  };

  // Seed 95 days of activity (denser in last 30 days)
  for (let d = 94; d >= 0; d -= 1) {
    const count = d <= 30 ? 2 + Math.floor(rand() * 3) : rand() < 0.65 ? 1 + Math.floor(rand() * 2) : 0;
    for (let k = 0; k < count; k += 1) {
      const isCli = rand() < 0.24;
      const proj = projects[Math.floor(rand() * (d <= 30 ? projects.length : 4))];
      const title = titles[(d + k * 3 + dbSeq) % titles.length];
      const calls = 14 + Math.floor(rand() * 28);
      const forceLowCache = (d === 2 && k === 0) || (d === 6 && k === 1);
      const rootId = addConv({ isCli, project: proj, title, dayOffset: d, calls, forceLowCache });

      if (!isCli && d <= 24 && rand() < 0.42) {
        const role = subRoles[Math.floor(rand() * subRoles.length)];
        addConv({
          isCli: false,
          project: proj,
          title: `${role}: ${title}`,
          dayOffset: d,
          calls: 8 + Math.floor(rand() * 14),
          parentId: rootId,
          agentName: role
        });
      }
      if (!isCli && d <= 18 && rand() < 0.22) {
        addConv({
          isCli: false,
          project: proj,
          title: 'Quick side check on edge case',
          dayOffset: d,
          calls: 2,
          parentId: rootId,
          isSideQ: true
        });
      }
    }
  }

  // Ensure a rich flagship session for the Session Drawer screenshot
  const heroId = addConv({
    isCli: false,
    project: 'acme-platform',
    title: 'Optimize WAL cache checkpointing & parallel scan',
    dayOffset: 0,
    calls: 42
  });
  addConv({ isCli: false, project: 'acme-platform', title: 'Benchmark immutable=1 vs WAL read', dayOffset: 0, calls: 18, parentId: heroId, agentName: 'research' });
  addConv({ isCli: false, project: 'acme-platform', title: 'Verify /btw dedup parity tests', dayOffset: 0, calls: 12, parentId: heroId, agentName: 'tester' });
  addConv({ isCli: false, project: 'acme-platform', title: 'Check SQLite PRAGMA busy_timeout behavior', dayOffset: 0, calls: 2, parentId: heroId, isSideQ: true });

  appSum.close();
  cliSum.close();
  return { appConvs, cliConvs };
}

async function startServe(args) {
  const proc = spawn(process.execPath, [CLI, '--serve', '--port=0', ...args], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const url = await new Promise((resolve, reject) => {
    let out = '';
    const t = setTimeout(() => reject(new Error(`serve timeout: ${out}`)), 8000);
    proc.stdout.on('data', (c) => {
      out += c.toString('utf8');
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (m) {
        clearTimeout(t);
        resolve(m[0]);
      }
    });
  });
  return {
    url,
    close: () =>
      new Promise((r) => {
        proc.kill('SIGTERM');
        proc.once('exit', () => r());
        setTimeout(r, 1000);
      })
  };
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-shots-'));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  let srv = null;
  let browser = null;
  try {
    const { appConvs, cliConvs } = buildSyntheticFixtures(tmp);
    const dataDir = path.join(tmp, 'data');
    srv = await startServe([
      `--data-dir=${dataDir}`,
      `--conversations-dir=${appConvs}`,
      `--cli-conversations-dir=${cliConvs}`
    ]);

    try {
      browser = await chromium.launch();
    } catch {
      browser = await chromium.launch({ channel: 'chrome' });
    }

    // 1. Dark Wide Dashboard
    const darkCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, colorScheme: 'dark' });
    const dPage = await darkCtx.newPage();
    await dPage.goto(srv.url, { waitUntil: 'networkidle' });
    await dPage.waitForSelector('.ta-kpi-val--hero');
    await dPage.click('[data-lang="en"]');
    await dPage.waitForTimeout(250);
    await dPage.screenshot({ path: path.join(OUT_DIR, 'dashboard-dark.png'), fullPage: false });

    // 2. Activity Heatmap + 24h Rhythm (Dark)
    await dPage.click('[data-dmode="activity"]');
    await dPage.waitForTimeout(200);
    await dPage.screenshot({ path: path.join(OUT_DIR, 'activity-heatmap.png'), fullPage: false });

    // 3. Narrow aux_pane (420px Dark)
    await dPage.click('[data-dmode="trend"]');
    await dPage.setViewportSize({ width: 420, height: 840 });
    await dPage.waitForTimeout(220);
    await dPage.screenshot({ path: path.join(OUT_DIR, 'aux-pane.png'), fullPage: false });
    await darkCtx.close();

    // 4. Light Wide Dashboard + 5. Session Detail Drawer
    const lightCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, colorScheme: 'light' });
    const lPage = await lightCtx.newPage();
    await lPage.goto(srv.url, { waitUntil: 'networkidle' });
    await lPage.waitForSelector('.ta-kpi-val--hero');
    await lPage.click('[data-lang="en"]');
    await lPage.waitForTimeout(250);
    await lPage.screenshot({ path: path.join(OUT_DIR, 'dashboard-light.png'), fullPage: false });

    await lPage.locator('.ta-sess-row').first().click();
    await lPage.waitForSelector('.ta-drawer:not([hidden])');
    await lPage.waitForTimeout(200);
    await lPage.screenshot({ path: path.join(OUT_DIR, 'session-drawer.png'), fullPage: false });
    await lightCtx.close();

    console.log(`[screenshots] Generated 5 synthetic 2x PNGs in ${OUT_DIR}`);
  } finally {
    await browser?.close();
    await srv?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
