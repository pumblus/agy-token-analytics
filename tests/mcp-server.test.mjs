import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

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

function spawnServer(scriptPath, args) {
  const child = spawn(process.execPath, [scriptPath, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  let err = '';
  let nextId = 1;
  const pending = new Map();
  child.stderr.on('data', (c) => (err += c.toString('utf8')));
  child.stdout.on('data', (c) => {
    buf += c.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const ent = pending.get(msg.id);
      if (ent) {
        pending.delete(msg.id);
        clearTimeout(ent.timer);
        if (msg.error) ent.reject(new Error(msg.error.message));
        else ent.resolve(msg.result);
      }
    }
  });
  return {
    request(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout ${method}: ${err}`)), 10000);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method, params = {}) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    async close() {
      child.stdin.end();
      await new Promise((r) => {
        const t = setTimeout(() => {
          child.kill('SIGTERM');
          r();
        }, 1200);
        child.once('exit', () => {
          clearTimeout(t);
          r();
        });
      });
    }
  };
}

test('standalone dist/ MCP server serves resources, open_usage, usage_report, wire v2 ETag, and save_pricing with zero node_modules', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-mcp-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const runtimeDir = path.join(tmp, 'standalone');
  fs.mkdirSync(runtimeDir, { recursive: true });
  for (const f of ['engine.mjs', 'worker.mjs', 'server.mjs', 'app.html']) {
    fs.copyFileSync(path.join(DIST, f), path.join(runtimeDir, f));
  }

  const appDir = path.join(tmp, 'convs');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(appDir, { recursive: true });

  const cid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const ts = Math.floor(Date.now() / 1000) - 60;
  const db = new DatabaseSync(path.join(appDir, `${cid}.db`));
  db.exec(`
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    CREATE TABLE trajectory_metadata_blob (data BLOB);
    CREATE TABLE trajectory_meta (trajectory_type INTEGER);
    CREATE TABLE parent_references (idx INTEGER PRIMARY KEY, data BLOB);
  `);
  db.prepare('INSERT INTO trajectory_meta VALUES (1)').run();
  db.prepare('INSERT INTO steps VALUES (0, 15, ?, NULL)').run(pbBytes(1, pbVarint(1, ts)));
  db.prepare('INSERT INTO gen_metadata VALUES (0, ?)').run(
    pbBytes(
      1,
      Buffer.concat([
        pbBytes(4, Buffer.concat([pbVarint(2, 500_000), pbVarint(3, 100_000), pbVarint(5, 1_000_000)])),
        pbBytes(19, 'gemini-4-neon'),
        pbBytes(21, 'Gemini 4 Neon (High)'),
        pbBytes(20, Buffer.concat([pbBytes(1, 'cascade_id'), pbBytes(2, cid)])),
        pbBytes(20, Buffer.concat([pbBytes(1, 'request_id'), pbBytes(2, 'r1')]))
      ])
    )
  );
  db.close();

  const client = spawnServer(path.join(runtimeDir, 'server.mjs'), [
    `--data-dir=${dataDir}`,
    `--conversations-dir=${appDir}`
  ]);
  t.after(() => client.close());

  const init = await client.request('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'test', version: '1.0' }
  });
  assert.ok(init.capabilities?.resources && init.capabilities?.tools);
  client.notify('notifications/initialized');

  const resList = await client.request('resources/list');
  assert.equal(resList.resources[0].uri, 'ui://agy-token-analytics/app.html');
  assert.equal(resList.resources[0].mimeType, 'text/html;profile=mcp-app');

  const tools = await client.request('tools/list');
  const names = tools.tools.map((x) => x.name).sort();
  assert.deepEqual(names, ['manage_update', 'open_usage', 'query_usage', 'save_pricing', 'usage_report']);
  const byName = Object.fromEntries(tools.tools.map((x) => [x.name, x]));
  for (const roName of ['open_usage', 'usage_report', 'query_usage']) {
    assert.equal(byName[roName].annotations?.readOnlyHint, true, `${roName} must declare readOnlyHint: true`);
    assert.equal(byName[roName].annotations?.destructiveHint, false, `${roName} must declare destructiveHint: false`);
  }
  assert.equal(byName.save_pricing.annotations?.readOnlyHint, false);
  assert.equal(byName.manage_update.annotations?.readOnlyHint, false);
  for (const n of names) {
    assert.ok(`mcp_agy-token-analytics_ta_${n}`.length <= 64);
  }

  const openRes = await client.request('tools/call', { name: 'open_usage', arguments: {} });
  assert.ok(!openRes.isError);
  assert.match(openRes.content[0].text, /Top Models/);
  assert.equal(openRes.structuredContent.windowSummary.calls, 1);

  const rep = await client.request('tools/call', { name: 'usage_report', arguments: { view: 'models', days: 30 } });
  assert.ok(!rep.isError);
  assert.match(rep.content[0].text, /Gemini 4 Neon/);

  const qWire = await client.request('tools/call', { name: 'query_usage', arguments: { format: 'wire' } });
  assert.equal(qWire.structuredContent.wireVersion, 2);
  const rev = qWire.structuredContent.rev;
  assert.ok(rev);

  const qUnchanged = await client.request('tools/call', { name: 'query_usage', arguments: { ifNoneMatchRev: rev } });
  assert.equal(qUnchanged.structuredContent.unchanged, true);

  const qForceUnchanged = await client.request('tools/call', { name: 'query_usage', arguments: { force: true, ifNoneMatchRev: rev } });
  assert.equal(qForceUnchanged.structuredContent.unchanged, true, 'normal refresh (force: true) must honor ifNoneMatchRev ETag');

  const saveRes = await client.request('tools/call', {
    name: 'save_pricing',
    arguments: { overrides: { 'gemini 4 neon': { in: 10, cache: 1, out: 20 } } }
  });
  assert.ok(!saveRes.isError);
  assert.equal(saveRes.structuredContent.hasCustomPricing, true);
  assert.ok(fs.existsSync(path.join(dataDir, 'config.json')));

  const updStatus = await client.request('tools/call', {
    name: 'manage_update',
    arguments: { action: 'status' }
  });
  assert.ok(!updStatus.isError);
  assert.equal(typeof updStatus.structuredContent.installRoot, 'string');
  assert.equal(updStatus.structuredContent.autoCheck, true);

  const updPref = await client.request('tools/call', {
    name: 'manage_update',
    arguments: { action: 'set_prefs', autoCheck: false }
  });
  assert.ok(!updPref.isError);
  assert.equal(updPref.structuredContent.autoCheck, false);
});
