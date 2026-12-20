import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  RUNTIME_RELEASE_FILES,
  UPDATE_BUNDLE_ASSET,
  UPDATE_BUNDLE_SHA256_ASSET,
  applyReleaseFiles,
  compareSemver,
  createPluginUpdater,
  extractBundleFiles,
  extractTarGzFiles,
  isValidSemver,
  parseReleaseAtomEntry,
  parseWebRedirectLocation,
  sha256Buffer
} from '../src/engine/updater.mjs';
import { packReleaseBundle } from '../scripts/pack-release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function writeSyntheticPlugin(dir, version = '0.1.0', marker = 'v1') {
  fs.mkdirSync(dir, { recursive: true });
  for (const rel of RUNTIME_RELEASE_FILES) {
    const full = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    if (rel === 'plugin.json') {
      fs.writeFileSync(
        full,
        JSON.stringify({ name: 'agy-token-analytics', version }, null, 2),
        'utf8'
      );
    } else if (rel === 'package.json') {
      fs.writeFileSync(
        full,
        JSON.stringify({ name: 'agy-token-analytics', version }, null, 2),
        'utf8'
      );
    } else if (rel === 'mcp_config.json') {
      fs.writeFileSync(full, JSON.stringify({ mcpServers: { ta: { command: 'node', args: [] } } }), 'utf8');
    } else {
      fs.writeFileSync(full, `// ${rel} ${version} ${marker}\n`, 'utf8');
    }
  }
}

function makeTarHeader(name, size, typeFlag = '0', mode = 0o644) {
  const buf = Buffer.alloc(512, 0);
  const nameBytes = Buffer.from(name, 'utf8');
  if (nameBytes.length > 100) throw new Error(`tar name too long for test helper: ${name}`);
  nameBytes.copy(buf, 0);
  buf.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
  buf.write('0000000\0', 108, 8, 'ascii');
  buf.write('0000000\0', 116, 8, 'ascii');
  buf.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  buf.write('00000000000\0', 136, 12, 'ascii');
  buf.write('        ', 148, 8, 'ascii'); // checksum placeholder
  buf.write(typeFlag, 156, 1, 'ascii');
  buf.write('ustar\0', 257, 6, 'ascii');
  buf.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += buf[i];
  buf.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return buf;
}

function buildSyntheticTarGz(prefix, fileEntries) {
  const chunks = [];
  for (const { relPath, content, typeFlag = '0', mode = 0o644 } of fileEntries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    chunks.push(makeTarHeader(`${prefix}/${relPath}`, typeFlag === '0' ? data.length : 0, typeFlag, mode));
    if (typeFlag === '0') {
      chunks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(chunks));
}

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        port: addr.port,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

test('semver helpers handle prefixes, prereleases, and invalid values', () => {
  assert.equal(isValidSemver('0.2.0'), true);
  assert.equal(isValidSemver('v1.2.3-rc.1'), true);
  assert.equal(isValidSemver('not-a-version'), false);
  assert.equal(compareSemver('0.1.0', '0.2.0'), -1);
  assert.equal(compareSemver('v0.2.0', '0.2.0'), 0);
  assert.equal(compareSemver('0.2.0-rc.1', '0.2.0'), -1);
  assert.equal(compareSemver('0.2.0', '0.2.0-rc.1'), 1);
  assert.equal(compareSemver('1.10.0', '1.2.9'), 1);
  assert.equal(compareSemver('invalid', '0.2.0'), 0);
});

test('packReleaseBundle & extractBundleFiles round-trip and reject tampering/traversal', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-pack-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const outDir = path.join(tmp, 'out');
  const packed = await packReleaseBundle({ rootDir: ROOT, outDir });
  assert.ok(fs.existsSync(packed.bundlePath));
  assert.ok(fs.existsSync(packed.shaPath));
  assert.equal(packed.fileCount, RUNTIME_RELEASE_FILES.length);

  const gzBuf = fs.readFileSync(packed.bundlePath);
  const extracted = extractBundleFiles(gzBuf, {
    expectedVersion: packed.version,
    expectedBundleSha256: packed.bundleSha256
  });
  assert.equal(extracted.version, packed.version);
  assert.equal(extracted.files.size, RUNTIME_RELEASE_FILES.length);

  // Wrong bundle sha256 rejected
  assert.throws(
    () => extractBundleFiles(gzBuf, { expectedBundleSha256: '0'.repeat(64) }),
    /SHA-256 mismatch/
  );

  // Path traversal rejected
  const badTrav = zlib.gzipSync(
    Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        name: 'agy-token-analytics',
        version: '0.2.0',
        files: {
          '../evil.mjs': { sha256: sha256Buffer(Buffer.from('x')), base64: Buffer.from('x').toString('base64') }
        }
      })
    )
  );
  assert.throws(() => extractBundleFiles(badTrav), /Disallowed file path/);

  // Tampered file hash rejected
  const badHash = zlib.gzipSync(
    Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        name: 'agy-token-analytics',
        version: '0.2.0',
        files: {
          'plugin.json': {
            sha256: 'a'.repeat(64),
            base64: Buffer.from(JSON.stringify({ name: 'agy-token-analytics', version: '0.2.0' })).toString('base64')
          }
        }
      })
    )
  );
  assert.throws(() => extractBundleFiles(badHash), /SHA-256 verification failed/);
});

test('extractTarGzFiles strips top-level folder, ignores non-allowlisted/symlinks, and validates plugin.json', () => {
  const entries = [];
  for (const rel of RUNTIME_RELEASE_FILES) {
    const content =
      rel === 'plugin.json'
        ? JSON.stringify({ name: 'agy-token-analytics', version: '0.3.0' })
        : `tar-${rel}`;
    entries.push({ relPath: rel, content });
  }
  entries.push({ relPath: 'extra/ignored.txt', content: 'should be skipped' });
  entries.push({ relPath: 'symlink-evil', content: '', typeFlag: '2' });

  const tarGz = buildSyntheticTarGz('pumblus-agy-token-analytics-abc123', entries);
  const extracted = extractTarGzFiles(tarGz, { expectedVersion: '0.3.0' });
  assert.equal(extracted.version, '0.3.0');
  assert.equal(extracted.files.size, RUNTIME_RELEASE_FILES.length);
  assert.equal(extracted.files.has('extra/ignored.txt'), false);
  assert.equal(extracted.files.has('symlink-evil'), false);
});

test('auto-check caching, ETag 304, autoCheck=false, 404, and unreachable errors', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-check-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const installDir = path.join(tmp, 'plugin');
  const dataDir = path.join(tmp, 'data');
  writeSyntheticPlugin(installDir, '0.1.0');

  let hits = 0;
  let mode = 'ok';
  const srv = await startMockServer((req, res) => {
    hits += 1;
    if (mode === '404') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Not Found' }));
      return;
    }
    if (req.headers['if-none-match'] === '"etag-v020"') {
      res.writeHead(304, { ETag: '"etag-v020"' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"etag-v020"' });
    res.end(
      JSON.stringify({
        tag_name: 'v0.2.0',
        name: 'v0.2.0',
        body: 'Updater release',
        html_url: `${srv.url}/releases/v0.2.0`,
        assets: []
      })
    );
  });
  t.after(() => srv.close());

  const updater = createPluginUpdater({
    dataDir,
    installRoot: installDir,
    runningVersion: '0.1.0',
    releaseApiUrl: `${srv.url}/latest`
  });

  // First auto check hits server
  const r1 = await updater.checkForUpdate({ auto: true });
  assert.equal(r1.ok, true);
  assert.equal(r1.hasUpdate, true);
  assert.equal(r1.latest.version, '0.2.0');
  assert.equal(hits, 1);

  // Second check within 12h uses cache
  const r2 = await updater.checkForUpdate({ auto: true });
  assert.equal(r2.fromCache, true);
  assert.equal(hits, 1);

  // Manually age lastCheckedAt to test ETag 304
  const stPath = path.join(dataDir, 'update-state.json');
  const st = JSON.parse(fs.readFileSync(stPath, 'utf8'));
  st.lastCheckedAt = Date.now() - 24 * 3600 * 1000;
  fs.writeFileSync(stPath, JSON.stringify(st), 'utf8');

  const r3 = await updater.checkForUpdate({ auto: true });
  assert.equal(r3.notModified, true);
  assert.equal(r3.hasUpdate, true);
  assert.equal(hits, 2);

  // autoCheck=false prevents network calls
  updater.setPreferences({ autoCheck: false });
  const r4 = await updater.checkForUpdate({ auto: true, force: true });
  assert.equal(r4.skipped, 'disabled');
  assert.equal(hits, 2);

  // 404 handled cleanly
  mode = '404';
  const r5 = await updater.checkForUpdate({ force: true });
  assert.equal(r5.ok, true);
  assert.equal(r5.noRelease, true);
  assert.equal(r5.hasUpdate, false);

  // Unreachable port fails gracefully without throwing
  const deadUpdater = createPluginUpdater({
    dataDir: path.join(tmp, 'dead-data'),
    installRoot: installDir,
    runningVersion: '0.1.0',
    releaseApiUrl: 'http://127.0.0.1:1/latest'
  });
  const r6 = await deadUpdater.checkForUpdate({ force: true });
  assert.equal(r6.ok, false);
  assert.equal(r6.networkError, true);
});

test('in-place applyUpdate supports bundle and tarball fallback, preserving PLUGIN_DATA', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-apply-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const installDir = path.join(tmp, 'custom-drive', 'agy-token-analytics');
  const dataDir = path.join(tmp, 'plugin-data');
  const srcV2 = path.join(tmp, 'src-v2');
  const outV2 = path.join(tmp, 'out-v2');
  writeSyntheticPlugin(installDir, '0.1.0', 'old');
  writeSyntheticPlugin(srcV2, '0.2.0', 'new-v2');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'config.json'), '{"keep":true}\n', 'utf8');
  fs.writeFileSync(path.join(dataDir, 'index.sqlite'), 'sqlite-sentinel', 'utf8');

  const packedV2 = await packReleaseBundle({
    rootDir: srcV2,
    outDir: outV2,
    skipBuildCheck: true,
    versionOverride: '0.2.0'
  });
  const tarV3 = buildSyntheticTarGz(
    'pumblus-agy-token-analytics-v3',
    RUNTIME_RELEASE_FILES.map((rel) => ({
      relPath: rel,
      content:
        rel === 'plugin.json' || rel === 'package.json'
          ? JSON.stringify({ name: 'agy-token-analytics', version: '0.3.0' })
          : `// ${rel} 0.3.0 tar-v3\n`
    }))
  );

  let releaseStage = 'v2';
  const srv = await startMockServer((req, res) => {
    if (req.url === '/bundle-v2') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(fs.readFileSync(packedV2.bundlePath));
      return;
    }
    if (req.url === '/bundle-v2.sha256') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(fs.readFileSync(packedV2.shaPath));
      return;
    }
    if (req.url === '/tar-v3') {
      res.writeHead(200, { 'Content-Type': 'application/gzip' });
      res.end(tarV3);
      return;
    }
    if (releaseStage === 'v2') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          tag_name: 'v0.2.0',
          name: 'v0.2.0',
          html_url: `${srv.url}/rel/v0.2.0`,
          assets: [
            { name: UPDATE_BUNDLE_ASSET, browser_download_url: `${srv.url}/bundle-v2`, size: packedV2.bundleBytes },
            { name: UPDATE_BUNDLE_SHA256_ASSET, browser_download_url: `${srv.url}/bundle-v2.sha256`, size: 128 }
          ]
        })
      );
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        tag_name: 'v0.3.0',
        name: 'v0.3.0',
        html_url: `${srv.url}/rel/v0.3.0`,
        tarball_url: `${srv.url}/tar-v3`,
        assets: []
      })
    );
  });
  t.after(() => srv.close());

  const updater = createPluginUpdater({
    dataDir,
    installRoot: installDir,
    runningVersion: '0.1.0',
    releaseApiUrl: `${srv.url}/latest`
  });

  // Update 1: bundle asset v0.1.0 -> v0.2.0
  const apply1 = await updater.applyUpdate({ expectedVersion: '0.2.0' });
  assert.equal(apply1.ok, true);
  assert.equal(apply1.formatUsed, 'bundle');
  assert.equal(apply1.toVersion, '0.2.0');
  assert.equal(apply1.restartRequired, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(installDir, 'plugin.json'), 'utf8')).version, '0.2.0');
  assert.match(fs.readFileSync(path.join(installDir, 'dist', 'server.mjs'), 'utf8'), /new-v2/);

  // No leftover .ta-update-* directories
  const leftovers = fs.readdirSync(installDir).filter((n) => n.startsWith('.ta-update-'));
  assert.deepEqual(leftovers, []);

  // PLUGIN_DATA untouched
  assert.equal(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'), '{"keep":true}\n');
  assert.equal(fs.readFileSync(path.join(dataDir, 'index.sqlite'), 'utf8'), 'sqlite-sentinel');

  // Update 2: tarball fallback v0.2.0 -> v0.3.0
  releaseStage = 'v3';
  const chk3 = await updater.checkForUpdate({ force: true });
  assert.equal(chk3.latest.version, '0.3.0');
  const apply2 = await updater.applyUpdate({ expectedVersion: '0.3.0' });
  assert.equal(apply2.ok, true);
  assert.equal(apply2.formatUsed, 'tarball');
  assert.equal(JSON.parse(fs.readFileSync(path.join(installDir, 'plugin.json'), 'utf8')).version, '0.3.0');
  assert.match(fs.readFileSync(path.join(installDir, 'dist', 'app.html'), 'utf8'), /tar-v3/);
});

test('git dirty guard blocks local edits but allows consecutive managed updates', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-git-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const repoDir = path.join(tmp, 'repo');
  const dataDir = path.join(tmp, 'data');
  writeSyntheticPlugin(repoDir, '0.1.0', 'orig');

  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

  const makeReleaseTar = (ver, marker) =>
    buildSyntheticTarGz(
      `repo-${ver}`,
      RUNTIME_RELEASE_FILES.map((rel) => ({
        relPath: rel,
        content:
          rel === 'plugin.json' || rel === 'package.json'
            ? JSON.stringify({ name: 'agy-token-analytics', version: ver })
            : `// ${rel} ${ver} ${marker}\n`
      }))
    );

  let ver = '0.2.0';
  let marker = 'managed-2';
  const srv = await startMockServer((req, res) => {
    if (req.url === '/tar') {
      res.writeHead(200, { 'Content-Type': 'application/gzip' });
      res.end(makeReleaseTar(ver, marker));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        tag_name: `v${ver}`,
        name: `v${ver}`,
        tarball_url: `${srv.url}/tar`,
        assets: []
      })
    );
  });
  t.after(() => srv.close());

  const updater = createPluginUpdater({
    dataDir,
    installRoot: repoDir,
    runningVersion: '0.1.0',
    releaseApiUrl: `${srv.url}/latest`
  });

  // Uncommitted local edit blocks update
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'local developer edit\n', 'utf8');
  const blocked = await updater.applyUpdate();
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blockReason, 'git_dirty');

  // Restore clean repo -> update 1 succeeds (0.1.0 -> 0.2.0)
  execFileSync('git', ['checkout', '--', 'README.md'], { cwd: repoDir, stdio: 'ignore' });
  const u1 = await updater.applyUpdate();
  assert.equal(u1.ok, true);
  assert.equal(u1.toVersion, '0.2.0');

  // Consecutive update 2 succeeds because dirty files match managed hashes (0.2.0 -> 0.3.0)
  ver = '0.3.0';
  marker = 'managed-3';
  await updater.checkForUpdate({ force: true });
  const u2 = await updater.applyUpdate();
  assert.equal(u2.ok, true);
  assert.equal(u2.toVersion, '0.3.0');

  // Manual user edit breaks managed hash -> update 3 blocked
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hand edited after update\n', 'utf8');
  ver = '0.4.0';
  marker = 'managed-4';
  await updater.checkForUpdate({ force: true });
  const u3 = await updater.applyUpdate();
  assert.equal(u3.ok, false);
  assert.equal(u3.blockReason, 'git_dirty');
});

test('applyReleaseFiles rolls back all files on mid-commit failure', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-rollback-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const installDir = path.join(tmp, 'plugin');
  writeSyntheticPlugin(installDir, '0.1.0', 'original');

  const filesMap = new Map();
  for (const rel of RUNTIME_RELEASE_FILES) {
    const content =
      rel === 'plugin.json'
        ? JSON.stringify({ name: 'agy-token-analytics', version: '0.2.0' })
        : `// ${rel} 0.2.0 updated\n`;
    const buffer = Buffer.from(content, 'utf8');
    filesMap.set(rel, { buffer, sha256: sha256Buffer(buffer), mode: 0o644 });
  }

  let thrown = null;
  try {
    applyReleaseFiles(installDir, filesMap, {
      beforeCommitFile(relPath) {
        if (relPath === 'plugin.json') {
          throw new Error('simulated crash before plugin.json');
        }
      }
    });
  } catch (err) {
    thrown = err;
  }

  assert.ok(thrown);
  assert.equal(thrown.rolledBack, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(installDir, 'plugin.json'), 'utf8')).version, '0.1.0');
  assert.match(fs.readFileSync(path.join(installDir, 'dist', 'server.mjs'), 'utf8'), /original/);
  assert.deepEqual(
    fs.readdirSync(installDir).filter((n) => n.startsWith('.ta-update-')),
    []
  );
});

test('web redirect + Atom feed parser, API 403 fallback, and 404 bundle->tarball fallback', async (t) => {
  assert.deepEqual(
    parseWebRedirectLocation('https://github.com/pumblus/agy-token-analytics/releases/tag/v0.2.1'),
    { tagName: 'v0.2.1', version: '0.2.1' }
  );
  assert.equal(parseWebRedirectLocation('https://github.com/pumblus/agy-token-analytics/releases'), null);

  const sampleAtom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>tag:github.com,2008:Repository/123/v0.2.1</id>
    <updated>2026-12-20T08:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/pumblus/agy-token-analytics/releases/tag/v0.2.1"/>
    <title>v0.2.1</title>
    <content type="html">&lt;p&gt;Fix &amp;amp; bypass rate limits&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Web redirect&lt;/li&gt;&lt;/ul&gt;</content>
  </entry>
</feed>`;
  const parsedAtom = parseReleaseAtomEntry(sampleAtom, 'v0.2.1');
  assert.equal(parsedAtom.name, 'v0.2.1');
  assert.equal(parsedAtom.publishedAt, '2026-12-20T08:00:00Z');
  assert.match(parsedAtom.body, /Fix & bypass rate limits/);
  assert.match(parsedAtom.body, /- Web redirect/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-web-fallback-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const installDir = path.join(tmp, 'plugin');
  const dataDir = path.join(tmp, 'data');
  writeSyntheticPlugin(installDir, '0.2.0', 'old-v020');

  const tarV021 = buildSyntheticTarGz(
    'pumblus-agy-token-analytics-v021',
    RUNTIME_RELEASE_FILES.map((rel) => ({
      relPath: rel,
      content:
        rel === 'plugin.json' || rel === 'package.json'
          ? JSON.stringify({ name: 'agy-token-analytics', version: '0.2.1' })
          : `// ${rel} 0.2.1 web-fallback\n`
    }))
  );

  let apiHits = 0;
  let webHits = 0;
  const srv = await startMockServer((req, res) => {
    if (req.url === '/api/latest') {
      apiHits += 1;
      res.writeHead(403, { 'Content-Type': 'application/json', 'x-ratelimit-remaining': '0' });
      res.end(JSON.stringify({ message: 'API rate limit exceeded' }));
      return;
    }
    if (req.url === '/pumblus/agy-token-analytics/releases/latest') {
      webHits += 1;
      res.writeHead(302, { Location: `${srv.url}/pumblus/agy-token-analytics/releases/tag/v0.2.1` });
      res.end();
      return;
    }
    if (req.url === '/pumblus/agy-token-analytics/releases.atom') {
      res.writeHead(200, { 'Content-Type': 'application/atom+xml' });
      res.end(sampleAtom);
      return;
    }
    if (req.url === '/pumblus/agy-token-analytics/archive/refs/tags/v0.2.1.tar.gz') {
      res.writeHead(200, { 'Content-Type': 'application/gzip' });
      res.end(tarV021);
      return;
    }
    // Simulate missing bundle asset (404) so updater falls back cleanly to tarball
    res.writeHead(404);
    res.end('Not Found');
  });
  t.after(() => srv.close());

  const updater = createPluginUpdater({
    dataDir,
    installRoot: installDir,
    runningVersion: '0.2.0',
    releaseApiUrl: `${srv.url}/api/latest`,
    releaseWebUrl: `${srv.url}/pumblus/agy-token-analytics/releases/latest`,
    releaseAtomUrl: `${srv.url}/pumblus/agy-token-analytics/releases.atom`
  });

  const chk = await updater.checkForUpdate({ force: true });
  assert.equal(chk.ok, true);
  assert.equal(chk.source, 'web');
  assert.equal(chk.hasUpdate, true);
  assert.equal(chk.latest.version, '0.2.1');
  assert.match(chk.latest.body, /bypass rate limits/);
  assert.equal(apiHits, 1);
  assert.equal(webHits, 1);

  const applied = await updater.applyUpdate({ expectedVersion: '0.2.1' });
  assert.equal(applied.ok, true);
  assert.equal(applied.formatUsed, 'tarball');
  assert.equal(applied.toVersion, '0.2.1');
  assert.equal(JSON.parse(fs.readFileSync(path.join(installDir, 'plugin.json'), 'utf8')).version, '0.2.1');
});
