import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  ENGINE_VERSION,
  TA_CACHE_SCHEMA_REV,
  classifyModelPool,
  createTokenAnalyticsEngine,
  decodeWirePayload,
  encodeWirePayload,
  estimateFactCost,
  formatUsd,
  parseProtoAll,
  parseUserPricingEntries,
  resolveModelPricing
} from '../dist/engine.mjs';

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
const makeStepMeta = (ts, tc = null) => {
  const parts = [pbBytes(1, pbVarint(1, ts))];
  if (tc) {
    const tcParts = [pbBytes(2, tc.name)];
    if (tc.argsJson) tcParts.push(pbBytes(3, tc.argsJson));
    parts.push(pbBytes(4, Buffer.concat(tcParts)));
  }
  return Buffer.concat(parts);
};
const makeGenBlob = ({ slug = 'claude-sonnet-4-6', label = 'Claude Sonnet 4.6', inTok = 100, outTok = 20, cacheRead = 0, thinkTok = 0, stepIndices = [], kv = {} }) => {
  const up = [pbVarint(2, inTok), pbVarint(3, outTok), pbVarint(5, cacheRead)];
  if (thinkTok > 0) up.push(pbVarint(9, thinkTok));
  const cp = [pbBytes(4, Buffer.concat(up)), pbBytes(19, slug), pbBytes(21, label)];
  for (const [k, v] of Object.entries(kv)) cp.push(pbBytes(20, Buffer.concat([pbBytes(1, k), pbBytes(2, String(v))])));
  const top = [pbBytes(1, Buffer.concat(cp))];
  if (stepIndices.length) top.push(pbBytes(2, Buffer.concat(stepIndices.map(encodeVarint))));
  return Buffer.concat(top);
};

function initConvSchema(db) {
  db.exec(`
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    CREATE TABLE trajectory_metadata_blob (data BLOB);
    CREATE TABLE trajectory_meta (trajectory_type INTEGER);
    CREATE TABLE parent_references (idx INTEGER PRIMARY KEY, data BLOB);
  `);
}

test('pricing catalog, cache savings, pool classification, and wire v2 round-trip', () => {
  assert.equal(ENGINE_VERSION, '0.3.0');
  assert.equal(TA_CACHE_SCHEMA_REV, 10);
  assert.equal(classifyModelPool({ label: 'Claude Sonnet 4.6' }), 'Claude');
  assert.equal(classifyModelPool({ slug: 'gpt-oss-120b-maas' }), 'Claude');
  assert.equal(classifyModelPool({ slug: 'gemini-4-argon-high' }), 'Argon');
  assert.equal(classifyModelPool({ slug: 'gemini-helium-high' }), 'Gemini');

  const g4h = resolveModelPricing('Gemini Helium (High)', 'Gemini');
  assert.equal(g4h.in, 1.5);
  assert.equal(g4h.cache, 0.075);
  assert.equal(g4h.out, 7.5);

  const cost = estimateFactCost({ model: 'Claude Sonnet 4.6', pool: 'Claude', inTok: 1_000_000, cacheRead: 2_000_000, outTok: 500_000 });
  assert.ok(Math.abs(cost.costUsd - 11.1) < 1e-6);
  // 2M * (3.0 - 0.3) = $5.40 saved via prompt cache
  assert.ok(Math.abs(cost.cacheSavedUsd - 5.4) < 1e-6);
  assert.equal(formatUsd(cost.costUsd, { mode: 'exact' }), '$11.10');

  const custom = parseUserPricingEntries({ 'claude sonnet 4.6': { in: 1, cache: 0.1, out: 5 } });
  const cCost = estimateFactCost({ model: 'Claude Sonnet 4.6', pool: 'Claude', inTok: 1_000_000, cacheRead: 0, outTok: 1_000_000 }, custom);
  assert.equal(cCost.custom, true);
  assert.ok(Math.abs(cCost.costUsd - 6.0) < 1e-6);

  const parsed = parseProtoAll(Buffer.concat([pbVarint(2, 42), pbBytes(19, 'gemini-4-neon')]));
  assert.equal(parsed.find((x) => x.f === 2)?.v, 42);

  // Wire v2 round-trip check
  const sample = {
    version: 2,
    schemaRev: 10,
    rev: 'abc123',
    generatedAt: '2026-12-19T00:00:00.000Z',
    nowSec: 1797600000,
    elapsedMs: 1.5,
    scope: 'all',
    selectedDates: [],
    stats: { dbCount: 1, scannedDbs: 1, totalCalls: 3 },
    pricing: { hasCustomPricing: false, overrides: null },
    projects: [{ key: 'proj', name: 'Proj', path: '/repo', isTemp: false }],
    conversations: {
      c1: { id: 'c1', store: 'app', title: 'Test', projectKey: 'proj', projectName: 'Proj', source: 'desktop', isSubagent: false, isSideQuestion: false, agentName: '', parentId: '', rootId: 'c1', lastTs: 1797600000, models: ['Gemini 4 Neon (High)'] }
    },
    facts: [
      { date: '2026-12-19', cid: 'c1', store: 'app', model: 'Gemini 4 Neon (High)', pool: 'Gemini', scenario: 'tools', subagentType: '', calls: 3, inTok: 1000, cacheRead: 5000, outTok: 200, thinkTok: 50, respTok: 150, total: 6200, weighted: 2700, billable: 1200 }
    ],
    hourlyRows: [{ date: '2026-12-19', store: 'app', hour: 14, calls: 3, weighted: 2700, total: 6200 }]
  };
  const decoded = decodeWirePayload(encodeWirePayload(sample));
  assert.equal(decoded.facts.length, 1);
  assert.equal(decoded.facts[0].calls, 3);
  assert.equal(decoded.facts[0].total, 6200);
  assert.equal(decoded.hourlySummary[14].calls, 3);
  assert.ok(decoded.facts[0].costUsd > 0);
  assert.ok(decoded.facts[0].cacheSavedUsd > 0);
});

test('0-byte -wal mtime invariance, immutable=1 zero-touch, /btw dedup, compaction billing, and SQLite cache self-heal', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-eng-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const appDir = path.join(tmp, 'app', 'conversations');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(appDir, { recursive: true });

  const oldSec = Math.floor((Date.now() - 10 * 86400_000) / 1000);
  const nowSec = Math.floor(Date.now() / 1000);
  const parentId = '11111111-1111-4111-8111-111111111111';
  const btwId = '22222222-2222-4222-8222-222222222222';

  // Parent DB with 1 normal call + 1 compaction call (step_type=23) + 0-byte -wal file
  const parentPath = path.join(appDir, `${parentId}.db`);
  const pdb = new DatabaseSync(parentPath);
  initConvSchema(pdb);
  pdb.prepare('INSERT INTO trajectory_meta VALUES (1)').run();
  pdb.prepare('INSERT INTO steps VALUES (0, 15, ?, NULL)').run(makeStepMeta(oldSec));
  const compMeta = Buffer.concat([
    pbBytes(1, pbVarint(1, oldSec + 10)),
    pbBytes(9, Buffer.concat([pbVarint(1, 1532), pbVarint(2, 500), pbVarint(3, 100), pbVarint(5, 1000), pbVarint(6, 1), pbBytes(7, 'req-comp')]))
  ]);
  pdb.prepare('INSERT INTO steps VALUES (1, 23, ?, NULL)').run(compMeta);
  pdb.prepare('INSERT INTO gen_metadata VALUES (0, ?)').run(
    makeGenBlob({ slug: 'gemini-4-neon', label: 'Gemini 4 Neon', inTok: 1000, outTok: 200, cacheRead: 4000, stepIndices: [0], kv: { cascade_id: parentId, request_id: 'req-p1' } })
  );
  pdb.close();
  const oldDate = new Date(oldSec * 1000);
  fs.utimesSync(parentPath, oldDate, oldDate);
  // Create a 0-byte -wal file with a NEWER mtime
  const walPath = `${parentPath}-wal`;
  fs.writeFileSync(walPath, Buffer.alloc(0));
  const walBefore = fs.statSync(walPath).mtimeMs;

  // /btw fork DB cloning req-p1 (must be deduped!) + 1 new call req-b1
  const bdb = new DatabaseSync(path.join(appDir, `${btwId}.db`));
  initConvSchema(bdb);
  bdb.prepare('INSERT INTO trajectory_meta VALUES (22)').run();
  bdb.prepare('INSERT INTO parent_references VALUES (0, ?)').run(Buffer.concat([pbVarint(2, 0), pbBytes(6, parentId)]));
  bdb.prepare('INSERT INTO steps VALUES (1, 14, ?, ?)').run(makeStepMeta(nowSec - 10), pbBytes(19, pbBytes(2, 'Side question check')));
  bdb.prepare('INSERT INTO steps VALUES (2, 15, ?, NULL)').run(makeStepMeta(nowSec - 5));
  bdb.prepare('INSERT INTO gen_metadata VALUES (0, ?)').run(
    makeGenBlob({ slug: 'gemini-4-neon', label: 'Gemini 4 Neon', inTok: 1000, outTok: 200, cacheRead: 4000, stepIndices: [0], kv: { request_id: 'req-p1' } })
  );
  bdb.prepare('INSERT INTO gen_metadata VALUES (1, ?)').run(
    makeGenBlob({ slug: 'gemini-4-neon', label: 'Gemini 4 Neon', inTok: 300, outTok: 50, cacheRead: 1200, stepIndices: [2], kv: { cascade_id: btwId, request_id: 'req-b1' } })
  );
  bdb.close();

  const eng = createTokenAnalyticsEngine({ dataDir, conversationsDir: appDir, enableWatch: true });
  t.after(() => eng.close());

  const r1 = await eng.queryTokenAnalytics({ maxDays: 365 });
  assert.equal(r1.stats.totalCalls, 3, '1 normal + 1 compaction + 1 unique /btw = 3 calls');
  assert.ok(r1.facts.some((f) => f.scenario === 'memory'), 'compaction step billed under memory');
  assert.equal(r1.conversations[btwId].isSideQuestion, true);
  assert.equal(r1.conversations[btwId].rootId, parentId);
  assert.equal(fs.statSync(walPath).mtimeMs, walBefore, 'immutable=1 must not touch 0-byte -wal mtime');
  assert.ok(fs.existsSync(path.join(dataDir, 'index.sqlite')), 'SQLite WAL cache created');

  // Second call hits 100% cache (0 misses!)
  const r2 = await eng.queryTokenAnalytics({ maxDays: 365 });
  assert.equal(r2.stats.cacheMisses, 0);
  assert.equal(r2.stats.totalCalls, 3);
  eng.close();

  // Corrupt index.sqlite -> next engine instance must self-heal transparently
  fs.writeFileSync(path.join(dataDir, 'index.sqlite'), 'NOT_A_SQLITE_DB_CORRUPT_HEADER');
  const eng2 = createTokenAnalyticsEngine({ dataDir, conversationsDir: appDir, enableWatch: false });
  t.after(() => eng2.close());
  const r3 = await eng2.queryTokenAnalytics({ maxDays: 365 });
  assert.equal(r3.stats.totalCalls, 3, 'engine must auto-heal corrupt index.sqlite');
});

test('worker_threads parallel scan handles >=20 DBs accurately', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-worker-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const appDir = path.join(tmp, 'convs');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(appDir, { recursive: true });

  const ts = Math.floor((Date.now() - 3600_000) / 1000);
  for (let i = 0; i < 24; i += 1) {
    const cid = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const db = new DatabaseSync(path.join(appDir, `${cid}.db`));
    initConvSchema(db);
    db.prepare('INSERT INTO trajectory_meta VALUES (1)').run();
    db.prepare('INSERT INTO steps VALUES (0, 15, ?, NULL)').run(makeStepMeta(ts + i));
    db.prepare('INSERT INTO gen_metadata VALUES (0, ?)').run(
      makeGenBlob({ slug: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', inTok: 100, outTok: 20, cacheRead: 400, stepIndices: [0], kv: { cascade_id: cid, request_id: `w-${i}` } })
    );
    db.close();
  }

  const eng = createTokenAnalyticsEngine({ dataDir, conversationsDir: appDir, enableWatch: false });
  t.after(() => eng.close());
  const res = await eng.queryTokenAnalytics({ maxDays: 365 });
  assert.equal(res.stats.dbCount, 24);
  assert.equal(res.stats.totalCalls, 24);
  assert.equal(res.stats.failedDbs, 0);
});
