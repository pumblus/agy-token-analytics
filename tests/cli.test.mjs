import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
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
});
