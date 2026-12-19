import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'cli.mjs');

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

test('CLI outputs pretty overview, --models markdown, and --json cleanly', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-cli-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const convDir = path.join(tmp, 'convs');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(convDir, { recursive: true });

  const cid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const ts = Math.floor(Date.now() / 1000) - 30;
  const db = new DatabaseSync(path.join(convDir, `${cid}.db`));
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
        pbBytes(4, Buffer.concat([pbVarint(2, 200_000), pbVarint(3, 40_000), pbVarint(5, 800_000)])),
        pbBytes(19, 'gemini-4-hydrogen'),
        pbBytes(21, 'Gemini 4 Hydrogen (High)'),
        pbBytes(20, Buffer.concat([pbBytes(1, 'cascade_id'), pbBytes(2, cid)])),
        pbBytes(20, Buffer.concat([pbBytes(1, 'request_id'), pbBytes(2, 'cli-r1')]))
      ])
    )
  );
  db.close();

  const baseArgs = [CLI, `--data-dir=${dataDir}`, `--conversations-dir=${convDir}`, '--no-color'];

  const overview = await execFileAsync(process.execPath, baseArgs);
  assert.match(overview.stdout, /agy-token-analytics/);
  assert.match(overview.stdout, /CACHE SAVED/);

  const models = await execFileAsync(process.execPath, [...baseArgs, '--models']);
  assert.match(models.stdout, /Gemini 4 Hydrogen \(High\)/);

  const jsonRes = await execFileAsync(process.execPath, [...baseArgs, '--json', '--view=hourly']);
  const parsed = JSON.parse(jsonRes.stdout);
  assert.equal(parsed.view, 'hourly');
  assert.equal(parsed.data.hourly.length, 24);
  assert.equal(parsed.data.totals.calls, 1);

  // --statusline (1-line + 2-line + snapshot reuse)
  const sl1 = await execFileAsync(process.execPath, [...baseArgs, '--statusline']);
  assert.match(sl1.stdout, /30d/);
  assert.ok(fs.existsSync(path.join(dataDir, 'statusline-snap.json')), 'statusline writes micro-snapshot');
  const sl2 = await execFileAsync(process.execPath, [...baseArgs, '--statusline', '--lines=2', '--cols=110']);
  assert.match(sl2.stdout, /Gemini 4 Hydrogen/);

  // Helper to pipe JSON stdin into --statusline
  const runSlStdin = (payload, extraArgs = []) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [...baseArgs, '--statusline', ...extraArgs], {
        stdio: ['pipe', 'pipe', 'pipe']
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (c) => (out += c.toString('utf8')));
      child.stderr.on('data', (c) => (err += c.toString('utf8')));
      child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}: ${err}`))));
      child.stdin.end(JSON.stringify(payload));
    });

  const future5h = new Date(Date.now() + 4 * 3600_000).toISOString();
  const future7d = new Date(Date.now() + 16 * 3600_000).toISOString();

  // Gemini dual quota from stdin
  const slGemini = await runSlStdin({
    terminal_width: 120,
    model: { id: 'Gemini 4 Neon (High)' },
    quota: {
      'gemini-5h': { remaining_fraction: 0.73, reset_time: future5h },
      'gemini-weekly': { remaining_fraction: 0.43, reset_time: future7d },
      '3p-5h': { remaining_fraction: 1.0 },
      '3p-weekly': { remaining_fraction: 0.9 }
    }
  });
  assert.match(slGemini, /5h 73%\(4h\)/);
  assert.match(slGemini, /7d 43%\(16h\)/);

  // Claude model picks 3p buckets
  const slClaude = await runSlStdin({
    terminal_width: 120,
    model: { id: 'Claude Sonnet 5.5 (High)' },
    quota: {
      'gemini-5h': { remaining_fraction: 0.1 },
      '3p-5h': { remaining_fraction: 0.85 },
      '3p-weekly': { remaining_fraction: 0.62 }
    }
  });
  assert.match(slClaude, /5h 85%/);
  assert.match(slClaude, /7d 62%/);

  // Narrow width omits countdowns cleanly
  const slNarrow = await runSlStdin({
    terminal_width: 65,
    model: { id: 'Gemini 4 Neon (High)' },
    quota: {
      'gemini-5h': { remaining_fraction: 0.73, reset_time: future5h },
      'gemini-weekly': { remaining_fraction: 0.43, reset_time: future7d }
    }
  });
  assert.match(slNarrow, /5h 73% · 7d 43%/);

  // Partial stdin.quota merges with cached quota-snap.json
  fs.writeFileSync(
    path.join(dataDir, 'quota-snap.json'),
    JSON.stringify({
      ts: Date.now(),
      buckets: {
        'gemini-5h': { remaining_fraction: 0.71, reset_time: future5h },
        'gemini-weekly': { remaining_fraction: 0.41, reset_time: future7d }
      }
    }),
    'utf8'
  );
  const slMerged = await runSlStdin({
    terminal_width: 110,
    model: { id: 'Gemini 4 Neon (High)' },
    quota: {
      'gemini-weekly': { remaining_fraction: 0.43, reset_time: future7d }
    }
  });
  assert.match(slMerged, /5h 71%\(4h\)/);
  assert.match(slMerged, /7d 43%\(16h\)/);

  // --print-statusline-cmd
  const snp = await execFileAsync(process.execPath, [CLI, '--print-statusline-cmd']);
  assert.match(snp.stdout, /stack_with_default/);

  // --tui --once narrow sidebar (every visible line <= 42 chars)
  const tuiNarrow = await execFileAsync(process.execPath, [...baseArgs, '--tui', '--once', '--cols=42']);
  for (const line of tuiNarrow.stdout.split('\n')) {
    assert.ok([...line].length <= 42, `narrow TUI line exceeded 42 chars (${[...line].length}): ${line}`);
  }

  // --tui --once wide
  const tuiWide = await execFileAsync(process.execPath, [...baseArgs, '--tui', '--once', '--cols=108']);
  assert.match(tuiWide.stdout, /TOP MODELS/);
  assert.match(tuiWide.stdout, /TOP PROJECTS/);

  // --check-update --json against loopback mock GitHub Releases endpoint
  const mockSrv = await new Promise((resolve) => {
    const s = http.createServer((_, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          tag_name: 'v9.9.9',
          name: 'v9.9.9 Test',
          body: 'Mock release notes',
          html_url: 'https://github.com/pumblus/agy-token-analytics/releases/tag/v9.9.9',
          assets: []
        })
      );
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((r) => mockSrv.close(() => r())));
  const mockPort = mockSrv.address().port;
  const updRes = await execFileAsync(
    process.execPath,
    [CLI, '--check-update', '--json', `--data-dir=${dataDir}`],
    { env: { ...process.env, TA_UPDATE_TEST_API_URL: `http://127.0.0.1:${mockPort}/latest` } }
  );
  const updJson = JSON.parse(updRes.stdout);
  assert.equal(updJson.ok, true);
  assert.equal(updJson.hasUpdate, true);
  assert.equal(updJson.latest.version, '9.9.9');
  assert.ok(updJson.installRoot);
});
