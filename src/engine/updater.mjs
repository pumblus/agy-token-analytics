/**
 * Self-contained, zero-runtime-dependency GitHub Release updater for agy-token-analytics.
 *
 * Key safety guarantees:
 * - Only trusts official GitHub hosts (or explicit loopback URLs via TA_UPDATE_TEST_API_URL in tests).
 * - Never writes outside the resolved install root; never touches ${PLUGIN_DATA} cache/pricing files.
 * - Stages & backs up inside installRoot itself (same drive on Windows -> avoids EXDEV).
 * - Commits runtime files with `plugin.json` LAST and rolls back in reverse order on any error.
 * - Preserves local git edits by refusing to overwrite dirty files not matching updater-managed hashes.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { ENGINE_VERSION } from '../shared/pricing.mjs';
import { readJsonSafe, resolveDefaultDataDir, writeFileAtomic } from './sqlite-io.mjs';

export const UPDATE_REPO_OWNER = 'pumblus';
export const UPDATE_REPO_NAME = 'agy-token-analytics';
export const UPDATE_REPO_URL = `https://github.com/${UPDATE_REPO_OWNER}/${UPDATE_REPO_NAME}`;
export const UPDATE_RELEASES_URL = `${UPDATE_REPO_URL}/releases`;
export const UPDATE_WEB_LATEST_URL = `${UPDATE_RELEASES_URL}/latest`;
export const UPDATE_ATOM_URL = `${UPDATE_RELEASES_URL}.atom`;
export const UPDATE_API_URL = `https://api.github.com/repos/${UPDATE_REPO_OWNER}/${UPDATE_REPO_NAME}/releases/latest`;
export const UPDATE_BUNDLE_ASSET = 'agy-token-analytics-bundle.json.gz';
export const UPDATE_BUNDLE_SHA256_ASSET = 'agy-token-analytics-bundle.json.gz.sha256';
export const AUTO_CHECK_INTERVAL_MS = 12 * 3600 * 1000;
export const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_EXTRACTED_FILE_BYTES = 12 * 1024 * 1024;
export const UPDATE_STATE_FILENAME = 'update-state.json';

/**
 * Exact ordered allowlist of runtime release files.
 * `plugin.json` MUST stay last so a partial crash never advertises the new version early.
 */
export const RUNTIME_RELEASE_FILES = Object.freeze([
  'dist/worker.mjs',
  'dist/engine.mjs',
  'dist/cli.mjs',
  'dist/server.mjs',
  'dist/app.html',
  'bin/cli.mjs',
  'assets/logo.svg',
  'skills/token-analytics/SKILL.md',
  'mcp_config.json',
  'package.json',
  'LICENSE',
  'README.md',
  'README.zh-CN.md',
  'plugin.json'
]);

export const REQUIRED_RELEASE_FILES = Object.freeze([
  'plugin.json',
  'mcp_config.json',
  'bin/cli.mjs',
  'dist/engine.mjs',
  'dist/worker.mjs',
  'dist/server.mjs',
  'dist/cli.mjs',
  'dist/app.html',
  'skills/token-analytics/SKILL.md'
]);

const RELEASE_FILE_SET = new Set(RUNTIME_RELEASE_FILES);
const EXECUTABLE_RELEASE_FILES = new Set(['bin/cli.mjs']);

const TRUSTED_DOWNLOAD_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
]);

const RETRY_DELAYS_MS = [40, 100, 220];
const syncSleepBuf = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(syncSleepBuf, 0, 0, ms);
}

function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().replace(/^[vV]/, '');
  const m = s.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : []
  };
}

export function isValidSemver(raw) {
  return parseSemver(raw) !== null;
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const x = aPre[i];
    const y = bPre[i];
    if (x === y) continue;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) return Number(x) > Number(y) ? 1 : -1;
    if (xNum) return -1;
    if (yNum) return 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function isSafeReleaseRelPath(relPath) {
  if (typeof relPath !== 'string' || !relPath) return false;
  if (relPath.startsWith('/') || relPath.includes('\\') || relPath.includes(':') || relPath.includes('\0')) {
    return false;
  }
  const segs = relPath.split('/');
  if (segs.some((seg) => !seg || seg === '.' || seg === '..')) return false;
  return RELEASE_FILE_SET.has(relPath);
}

export function formatDriveLabel(absPath) {
  const s = String(absPath || '').trim();
  const winDrive = s.match(/^([A-Za-z]:)[\\/]/);
  if (winDrive) return `${winDrive[1].toUpperCase()}\\`;
  const unc = s.match(/^(\\\\[^\\]+\\[^\\]+)/);
  if (unc) return unc[1];
  const home = os.homedir();
  if (home && (s === home || s.startsWith(`${home}/`))) {
    return '~';
  }
  const parts = s.split('/').filter(Boolean);
  return parts.length > 0 ? `/${parts[0]}` : '/';
}

function isLoopbackHttpUrl(urlObj) {
  return (
    urlObj.protocol === 'http:' &&
    urlObj.hostname === '127.0.0.1' &&
    Boolean(urlObj.port) &&
    !urlObj.username &&
    !urlObj.password
  );
}

export function isTrustedDownloadUrl(urlStr, { allowLoopback = false } = {}) {
  try {
    const u = new URL(String(urlStr || ''));
    if (u.username || u.password) return false;
    if (allowLoopback && isLoopbackHttpUrl(u)) return true;
    return u.protocol === 'https:' && TRUSTED_DOWNLOAD_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function resolveTestApiUrlFromEnv() {
  const raw = String(process.env.TA_UPDATE_TEST_API_URL || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    return isLoopbackHttpUrl(u) ? u.href : '';
  } catch {
    return '';
  }
}

function validateExtractedMap(files, expectedVersion = '') {
  for (const reqPath of REQUIRED_RELEASE_FILES) {
    const entry = files.get(reqPath);
    if (!entry || !entry.buffer || entry.buffer.length === 0) {
      throw new Error(`Release package missing required file: ${reqPath}`);
    }
  }
  let manifest;
  try {
    manifest = JSON.parse(files.get('plugin.json').buffer.toString('utf8'));
  } catch (err) {
    throw new Error(`Invalid plugin.json inside release package: ${err?.message || err}`);
  }
  if (!manifest || manifest.name !== UPDATE_REPO_NAME) {
    throw new Error(`Unexpected plugin name in release package: ${manifest?.name || 'unknown'}`);
  }
  if (!isValidSemver(manifest.version)) {
    throw new Error(`Invalid plugin version in release package: ${manifest.version}`);
  }
  if (expectedVersion && compareSemver(manifest.version, expectedVersion) !== 0) {
    throw new Error(
      `Release package version mismatch (expected ${expectedVersion}, got ${manifest.version})`
    );
  }
  return manifest.version;
}

export function extractBundleFiles(gzBuffer, { expectedVersion = '', expectedBundleSha256 = '' } = {}) {
  if (!Buffer.isBuffer(gzBuffer) || gzBuffer.length === 0) {
    throw new Error('Empty release bundle payload');
  }
  if (expectedBundleSha256) {
    const expected = String(expectedBundleSha256).trim().toLowerCase();
    const actual = sha256Buffer(gzBuffer).toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(expected) || actual !== expected) {
      throw new Error(`Release bundle SHA-256 mismatch (expected ${expected.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`);
    }
  }

  let jsonText;
  try {
    jsonText = zlib.gunzipSync(gzBuffer, { maxOutputLength: MAX_DOWNLOAD_BYTES * 2 }).toString('utf8');
  } catch (err) {
    throw new Error(`Failed to decompress release bundle: ${err?.message || err}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Invalid release bundle JSON: ${err?.message || err}`);
  }

  if (!parsed || parsed.schemaVersion !== 1 || parsed.name !== UPDATE_REPO_NAME) {
    throw new Error('Unsupported release bundle schema or plugin name');
  }
  if (!isValidSemver(parsed.version)) {
    throw new Error(`Invalid release bundle version: ${parsed.version}`);
  }
  if (expectedVersion && compareSemver(parsed.version, expectedVersion) !== 0) {
    throw new Error(`Release bundle version mismatch (expected ${expectedVersion}, got ${parsed.version})`);
  }
  if (!parsed.files || typeof parsed.files !== 'object' || Array.isArray(parsed.files)) {
    throw new Error('Release bundle missing files map');
  }

  const files = new Map();
  for (const [relPath, meta] of Object.entries(parsed.files)) {
    if (!isSafeReleaseRelPath(relPath)) {
      throw new Error(`Disallowed file path in release bundle: ${relPath}`);
    }
    if (!meta || typeof meta.base64 !== 'string' || typeof meta.sha256 !== 'string') {
      throw new Error(`Malformed file entry in release bundle: ${relPath}`);
    }
    const buffer = Buffer.from(meta.base64, 'base64');
    if (buffer.length > MAX_EXTRACTED_FILE_BYTES) {
      throw new Error(`Release file exceeds size limit: ${relPath}`);
    }
    const actualSha = sha256Buffer(buffer).toLowerCase();
    if (actualSha !== meta.sha256.trim().toLowerCase()) {
      throw new Error(`SHA-256 verification failed for ${relPath}`);
    }
    const mode = EXECUTABLE_RELEASE_FILES.has(relPath) ? 0o755 : 0o644;
    files.set(relPath, { buffer, sha256: actualSha, mode });
  }

  const version = validateExtractedMap(files, expectedVersion || parsed.version);
  return { version, files };
}

function readTarString(buf, start, length) {
  const slice = buf.subarray(start, start + length);
  const zero = slice.indexOf(0);
  return slice.subarray(0, zero >= 0 ? zero : slice.length).toString('utf8');
}

function parseTarOctal(buf, start, length) {
  const str = readTarString(buf, start, length).trim();
  if (!str) return 0;
  const val = parseInt(str, 8);
  return Number.isFinite(val) && val >= 0 ? val : 0;
}

function parsePaxRecords(buf) {
  const out = {};
  let offset = 0;
  while (offset < buf.length) {
    const sp = buf.indexOf(0x20, offset); // ' '
    if (sp <= offset) break;
    const recLen = parseInt(buf.subarray(offset, sp).toString('ascii'), 10);
    if (!Number.isFinite(recLen) || recLen <= 0 || offset + recLen > buf.length) break;
    const rec = buf.subarray(sp + 1, offset + recLen - 1).toString('utf8');
    const eq = rec.indexOf('=');
    if (eq > 0) {
      out[rec.slice(0, eq)] = rec.slice(eq + 1);
    }
    offset += recLen;
  }
  return out;
}

export function extractTarGzFiles(gzBuffer, { expectedVersion = '' } = {}) {
  if (!Buffer.isBuffer(gzBuffer) || gzBuffer.length === 0) {
    throw new Error('Empty tarball payload');
  }
  let tar;
  try {
    tar = zlib.gunzipSync(gzBuffer, { maxOutputLength: MAX_DOWNLOAD_BYTES * 3 });
  } catch (err) {
    throw new Error(`Failed to decompress release tarball: ${err?.message || err}`);
  }

  const files = new Map();
  let offset = 0;
  let paxHeaders = {};
  let gnuLongName = '';

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    offset += 512;

    const rawName = readTarString(header, 0, 100);
    const size = parseTarOctal(header, 124, 12);
    const typeFlag = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const magic = readTarString(header, 257, 6);
    const prefix = magic.startsWith('ustar') ? readTarString(header, 345, 155) : '';

    const dataStart = offset;
    const dataEnd = offset + size;
    if (dataEnd > tar.length) {
      throw new Error('Truncated release tarball entry');
    }
    const content = tar.subarray(dataStart, dataEnd);
    offset += Math.ceil(size / 512) * 512;

    if (typeFlag === 'x') {
      paxHeaders = { ...paxHeaders, ...parsePaxRecords(content) };
      continue;
    }
    if (typeFlag === 'g') {
      continue;
    }
    if (typeFlag === 'L') {
      gnuLongName = content.toString('utf8').replace(/\0+$/, '');
      continue;
    }

    const fullPath =
      paxHeaders.path ||
      gnuLongName ||
      (prefix ? `${prefix}/${rawName}` : rawName);
    paxHeaders = {};
    gnuLongName = '';

    if (typeFlag !== '0') continue;

    // Strip single top-level GitHub archive folder (e.g. pumblus-agy-token-analytics-<sha>/)
    const normalized = String(fullPath || '').replace(/^\.\//, '');
    const slash = normalized.indexOf('/');
    const relPath = slash >= 0 ? normalized.slice(slash + 1) : normalized;
    if (!isSafeReleaseRelPath(relPath)) continue;

    if (content.length > MAX_EXTRACTED_FILE_BYTES) {
      throw new Error(`Tarball file exceeds size limit: ${relPath}`);
    }
    const buffer = Buffer.from(content);
    const mode = EXECUTABLE_RELEASE_FILES.has(relPath) ? 0o755 : 0o644;
    files.set(relPath, { buffer, sha256: sha256Buffer(buffer), mode });
  }

  const version = validateExtractedMap(files, expectedVersion);
  return { version, files };
}

function defaultState() {
  return {
    autoCheck: true,
    lastCheckedAt: 0,
    etag: '',
    noRelease: false,
    latest: null,
    installs: {}
  };
}

function loadState(statePath) {
  const raw = readJsonSafe(statePath, null);
  if (!raw || typeof raw !== 'object') return defaultState();
  return {
    autoCheck: raw.autoCheck !== false,
    lastCheckedAt: Number(raw.lastCheckedAt) || 0,
    etag: typeof raw.etag === 'string' ? raw.etag : '',
    noRelease: Boolean(raw.noRelease),
    latest: raw.latest && typeof raw.latest === 'object' ? raw.latest : null,
    installs: raw.installs && typeof raw.installs === 'object' && !Array.isArray(raw.installs) ? raw.installs : {}
  };
}

function saveState(statePath, state) {
  writeFileAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`);
}

function parseGitDirtyPaths(output) {
  const tokens = String(output || '').split('\0').filter(Boolean);
  const paths = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const rel = entry.slice(3).replace(/\\/g, '/');
    if (rel) paths.push(rel);
    // Porcelain v1 -z emits old path as the next NUL token for renames/copies.
    if ((status[0] === 'R' || status[0] === 'C') && i + 1 < tokens.length) {
      i += 1;
    }
  }
  return [...new Set(paths)];
}

export function inspectInstallTarget({ installRoot, runningVersion = ENGINE_VERSION, state = null }) {
  const candidate = String(installRoot || process.env.PLUGIN_ROOT || '').trim();
  if (!candidate) {
    return {
      installRoot: '',
      driveLabel: '',
      installKind: 'unknown',
      runningVersion,
      installedVersion: runningVersion,
      restartRequired: false,
      canSelfUpdate: false,
      blockReason: 'missing_manifest',
      gitDirty: false
    };
  }

  let realRoot;
  try {
    realRoot = fs.realpathSync(candidate);
  } catch {
    realRoot = path.resolve(candidate);
  }
  const driveLabel = formatDriveLabel(realRoot);

  const manifestPath = path.join(realRoot, 'plugin.json');
  const manifest = readJsonSafe(manifestPath, null);
  if (!manifest || manifest.name !== UPDATE_REPO_NAME) {
    return {
      installRoot: realRoot,
      driveLabel,
      installKind: 'unknown',
      runningVersion,
      installedVersion: runningVersion,
      restartRequired: false,
      canSelfUpdate: false,
      blockReason: 'missing_manifest',
      gitDirty: false
    };
  }

  const installedVersion = isValidSemver(manifest.version) ? manifest.version : runningVersion;
  const restartRequired =
    isValidSemver(installedVersion) &&
    isValidSemver(runningVersion) &&
    compareSemver(installedVersion, runningVersion) > 0;

  let canSelfUpdate = true;
  let blockReason = '';

  if (process.platform !== 'win32') {
    try {
      fs.accessSync(realRoot, fs.constants.W_OK);
    } catch {
      canSelfUpdate = false;
      blockReason = 'readonly';
    }
  }

  const isGit = fs.existsSync(path.join(realRoot, '.git'));
  const installKind = isGit ? 'git' : 'directory';
  let gitDirty = false;
  let gitDirtyFiles = [];

  if (isGit && canSelfUpdate) {
    try {
      const out = execFileSync('git', ['-C', realRoot, 'status', '--porcelain=v1', '-z'], {
        timeout: 2000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
      });
      const dirtyPaths = parseGitDirtyPaths(out);
      const managedFiles = state?.installs?.[realRoot]?.files || {};
      const realDirty = [];
      for (const rel of dirtyPaths) {
        const expectedSha = managedFiles[rel];
        if (!expectedSha) {
          realDirty.push(rel);
          continue;
        }
        try {
          const buf = fs.readFileSync(path.join(realRoot, ...rel.split('/')));
          if (sha256Buffer(buf).toLowerCase() !== String(expectedSha).toLowerCase()) {
            realDirty.push(rel);
          }
        } catch {
          realDirty.push(rel);
        }
      }
      if (realDirty.length > 0) {
        gitDirty = true;
        gitDirtyFiles = realDirty;
        canSelfUpdate = false;
        blockReason = 'git_dirty';
      }
    } catch {
      // git binary unavailable or failed: do not falsely block if files are writable
    }
  }

  return {
    installRoot: realRoot,
    driveLabel,
    installKind,
    runningVersion,
    installedVersion,
    restartRequired,
    canSelfUpdate,
    blockReason,
    gitDirty,
    ...(gitDirtyFiles.length > 0 ? { gitDirtyFiles: gitDirtyFiles.slice(0, 8) } : {})
  };
}

function cleanupStaleUpdateDirs(realRoot) {
  try {
    for (const ent of fs.readdirSync(realRoot, { withFileTypes: true })) {
      if (ent.isDirectory() && (ent.name.startsWith('.ta-update-staging-') || ent.name.startsWith('.ta-update-backup-'))) {
        try {
          fs.rmSync(path.join(realRoot, ent.name), { recursive: true, force: true });
        } catch {}
      }
    }
  } catch {}
}

function isRetryableFsError(err) {
  const code = String(err?.code || '');
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
}

function moveWithRetry(src, dst) {
  let lastErr;
  for (let i = 0; i <= RETRY_DELAYS_MS.length; i += 1) {
    try {
      fs.renameSync(src, dst);
      return;
    } catch (err) {
      lastErr = err;
      if (i < RETRY_DELAYS_MS.length && isRetryableFsError(err)) {
        sleepSync(RETRY_DELAYS_MS[i]);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export function applyReleaseFiles(realRoot, filesMap, { beforeCommitFile = null } = {}) {
  cleanupStaleUpdateDirs(realRoot);

  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const stagingDir = path.join(realRoot, `.ta-update-staging-${stamp}`);
  const backupDir = path.join(realRoot, `.ta-update-backup-${stamp}`);

  const orderedEntries = [];
  for (const relPath of RUNTIME_RELEASE_FILES) {
    const entry = filesMap.get(relPath);
    if (entry) orderedEntries.push([relPath, entry]);
  }
  if (orderedEntries.length === 0) {
    throw new Error('No release files to apply');
  }

  // Phase 1: Stage inside realRoot (guaranteed same drive / filesystem on Windows).
  try {
    fs.mkdirSync(stagingDir, { recursive: true });
    for (const [relPath, entry] of orderedEntries) {
      const stagedPath = path.join(stagingDir, ...relPath.split('/'));
      fs.mkdirSync(path.dirname(stagedPath), { recursive: true });
      fs.writeFileSync(stagedPath, entry.buffer);
      const st = fs.statSync(stagedPath);
      if (st.size !== entry.buffer.length) {
        throw new Error(`Staged size mismatch for ${relPath}`);
      }
    }
  } catch (err) {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
    throw err;
  }

  // Phase 2: Commit in RUNTIME_RELEASE_FILES order (`plugin.json` last), with full rollback.
  const applied = [];
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    for (const [relPath, entry] of orderedEntries) {
      const stagedPath = path.join(stagingDir, ...relPath.split('/'));
      const targetPath = path.join(realRoot, ...relPath.split('/'));
      const bakPath = path.join(backupDir, ...relPath.split('/'));

      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.mkdirSync(path.dirname(bakPath), { recursive: true });

      const existed = fs.existsSync(targetPath);
      if (existed) {
        try {
          moveWithRetry(targetPath, bakPath);
        } catch {
          fs.copyFileSync(targetPath, bakPath);
        }
      }

      const record = { relPath, targetPath, bakPath, existed };
      applied.push(record);

      if (typeof beforeCommitFile === 'function') {
        beforeCommitFile(relPath, targetPath);
      }

      try {
        moveWithRetry(stagedPath, targetPath);
      } catch (err) {
        if (isRetryableFsError(err) || err?.code === 'EEXIST') {
          fs.writeFileSync(targetPath, entry.buffer);
        } else {
          throw err;
        }
      }

      if (process.platform !== 'win32') {
        try {
          fs.chmodSync(targetPath, entry.mode || 0o644);
        } catch {}
      }
    }
  } catch (err) {
    for (let i = applied.length - 1; i >= 0; i -= 1) {
      const rec = applied[i];
      try {
        if (rec.existed && fs.existsSync(rec.bakPath)) {
          fs.mkdirSync(path.dirname(rec.targetPath), { recursive: true });
          try {
            moveWithRetry(rec.bakPath, rec.targetPath);
          } catch {
            fs.copyFileSync(rec.bakPath, rec.targetPath);
          }
        } else if (!rec.existed && fs.existsSync(rec.targetPath)) {
          fs.unlinkSync(rec.targetPath);
        }
      } catch {}
    }
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch {}
    const wrapped = err instanceof Error ? err : new Error(String(err));
    wrapped.rolledBack = true;
    throw wrapped;
  }

  try {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  } catch {}
  try {
    fs.rmSync(backupDir, { recursive: true, force: true });
  } catch {}

  const shaMap = {};
  for (const [relPath, entry] of orderedEntries) {
    shaMap[relPath] = entry.sha256;
  }
  return { updatedCount: orderedEntries.length, shaMap };
}

async function readResponseWithLimit(response, maxBytes) {
  const contentLen = Number(response.headers.get('content-length') || 0);
  if (contentLen > maxBytes) {
    throw new Error(`Download exceeds maximum allowed size (${maxBytes} bytes)`);
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(`Download exceeds maximum allowed size (${maxBytes} bytes)`);
    }
    return Buffer.from(ab);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {}
      throw new Error(`Download exceeds maximum allowed size (${maxBytes} bytes)`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, num) => {
      const cp = parseInt(num, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&amp;/g, '&');
}

function atomHtmlToText(html) {
  const unescapedXml = decodeXmlEntities(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '');
  return decodeXmlEntities(unescapedXml)
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function parseWebRedirectLocation(locationHeader) {
  const raw = String(locationHeader || '').trim();
  if (!raw) return null;
  const match = raw.match(/\/releases\/tag\/([^/?#]+)/);
  if (!match) return null;
  let tagName;
  try {
    tagName = decodeURIComponent(match[1]).trim();
  } catch {
    tagName = match[1].trim();
  }
  const version = tagName.replace(/^[vV]/, '');
  if (!isValidSemver(version)) return null;
  return { tagName, version };
}

export function parseReleaseAtomEntry(xmlText, targetTagName) {
  const xml = String(xmlText || '');
  const want = String(targetTagName || '').trim();
  if (!xml || !want) return null;
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let match;
  while ((match = entryRe.exec(xml)) !== null) {
    const block = match[1];
    const linkMatch = block.match(/<link\b[^>]*href="([^"]*\/releases\/tag\/([^"?#]+))"[^>]*>/i);
    const idMatch = block.match(/<id[^>]*>([\s\S]*?)<\/id>/i);
    let entryTag = '';
    if (linkMatch) {
      try {
        entryTag = decodeURIComponent(linkMatch[2]).trim();
      } catch {
        entryTag = linkMatch[2].trim();
      }
    } else if (idMatch) {
      const idStr = idMatch[1].trim();
      const parts = idStr.split('/');
      entryTag = parts[parts.length - 1] || '';
    }
    if (entryTag !== want) continue;

    const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const updatedMatch = block.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i);
    const contentMatch = block.match(/<content\b[^>]*>([\s\S]*?)<\/content>/i);

    const name = titleMatch ? decodeXmlEntities(titleMatch[1]).trim() : want;
    const publishedAt = updatedMatch ? updatedMatch[1].trim() : '';
    const bodyRaw = contentMatch ? atomHtmlToText(contentMatch[1]) : '';
    const body = bodyRaw.length > 4000 ? `${bodyRaw.slice(0, 4000)}…` : bodyRaw;
    return { name: name || want, publishedAt, body };
  }
  return null;
}

function resolveBaseUrlFromRedirect(locationUrl, fallbackBase = UPDATE_REPO_URL) {
  try {
    const u = new URL(locationUrl, `${fallbackBase}/`);
    const idx = u.pathname.indexOf('/releases/tag/');
    if (idx > 0) return `${u.origin}${u.pathname.slice(0, idx)}`;
    return u.origin === 'https://github.com' ? UPDATE_REPO_URL : u.origin;
  } catch {
    return fallbackBase;
  }
}

function buildDeterministicRelease(
  tagName,
  version,
  { baseUrl = UPDATE_REPO_URL, name = '', body = '', publishedAt = '' } = {}
) {
  const cleanBase = String(baseUrl || UPDATE_REPO_URL).replace(/\/+$/, '');
  const encTag = encodeURIComponent(tagName);
  const trimmedBody = String(body || '').trim();
  return {
    tagName,
    version,
    name: String(name || tagName).trim(),
    body: trimmedBody.length > 4000 ? `${trimmedBody.slice(0, 4000)}…` : trimmedBody,
    htmlUrl: `${cleanBase}/releases/tag/${encTag}`,
    publishedAt: String(publishedAt || ''),
    assetUrl: `${cleanBase}/releases/download/${encTag}/${UPDATE_BUNDLE_ASSET}`,
    assetSha256Url: `${cleanBase}/releases/download/${encTag}/${UPDATE_BUNDLE_SHA256_ASSET}`,
    assetSize: 0,
    tarballUrl: `${cleanBase}/archive/refs/tags/${encTag}.tar.gz`
  };
}

function parseReleaseJson(raw, { allowLoopback = false } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const tagName = String(raw.tag_name || '').trim();
  const version = tagName.replace(/^[vV]/, '');
  if (!isValidSemver(version)) return null;

  const assets = Array.isArray(raw.assets) ? raw.assets : [];
  const bundleAsset = assets.find((a) => a && a.name === UPDATE_BUNDLE_ASSET);
  const shaAsset = assets.find((a) => a && a.name === UPDATE_BUNDLE_SHA256_ASSET);

  const assetUrl = bundleAsset?.browser_download_url && isTrustedDownloadUrl(bundleAsset.browser_download_url, { allowLoopback })
    ? String(bundleAsset.browser_download_url)
    : '';
  const assetSha256Url = shaAsset?.browser_download_url && isTrustedDownloadUrl(shaAsset.browser_download_url, { allowLoopback })
    ? String(shaAsset.browser_download_url)
    : '';
  const tarballUrl = raw.tarball_url && isTrustedDownloadUrl(raw.tarball_url, { allowLoopback })
    ? String(raw.tarball_url)
    : '';
  const htmlUrl = raw.html_url && isTrustedDownloadUrl(raw.html_url, { allowLoopback })
    ? String(raw.html_url)
    : UPDATE_RELEASES_URL;

  const body = String(raw.body || '').trim();
  return {
    tagName: tagName || `v${version}`,
    version,
    name: String(raw.name || tagName || `v${version}`).trim(),
    body: body.length > 4000 ? `${body.slice(0, 4000)}…` : body,
    htmlUrl,
    publishedAt: typeof raw.published_at === 'string' ? raw.published_at : '',
    assetUrl,
    assetSha256Url,
    assetSize: Number(bundleAsset?.size) || 0,
    tarballUrl
  };
}

function buildStatusPayload(target, state, extra = {}) {
  const latest = state.latest || null;
  const hasUpdate = Boolean(
    latest &&
      isValidSemver(latest.version) &&
      compareSemver(latest.version, target.installedVersion) > 0
  );
  return {
    ok: extra.ok !== false,
    repoUrl: UPDATE_REPO_URL,
    releasesUrl: UPDATE_RELEASES_URL,
    autoCheck: state.autoCheck,
    lastCheckedAt: state.lastCheckedAt || 0,
    noRelease: Boolean(state.noRelease),
    hasUpdate,
    latest,
    ...target,
    ...extra
  };
}

function formatBlockMessage(reason) {
  if (reason === 'git_dirty') {
    return 'Local git checkout has uncommitted changes. Commit/stash them or update manually with git pull.';
  }
  if (reason === 'readonly') {
    return 'Plugin install directory is read-only (likely managed by Antigravity or system permissions).';
  }
  return 'Could not verify plugin.json at the detected install directory.';
}

export function createPluginUpdater({
  dataDir = '',
  installRoot = '',
  runningVersion = ENGINE_VERSION,
  releaseApiUrl = '',
  releaseWebUrl = '',
  releaseAtomUrl = '',
  fetchImpl = null
} = {}) {
  const resolvedDataDir = dataDir && String(dataDir).trim() ? path.resolve(String(dataDir).trim()) : resolveDefaultDataDir();
  const statePath = path.join(resolvedDataDir, UPDATE_STATE_FILENAME);
  const envTestUrl = resolveTestApiUrlFromEnv();
  const explicitApiMode = Boolean(releaseApiUrl || envTestUrl);
  const apiUrl = releaseApiUrl || envTestUrl || UPDATE_API_URL;
  const webLatestUrl = releaseWebUrl || UPDATE_WEB_LATEST_URL;
  const atomFeedUrl = releaseAtomUrl || (releaseWebUrl ? '' : UPDATE_ATOM_URL);
  const allowLoopback = Boolean(releaseApiUrl || releaseWebUrl || releaseAtomUrl || envTestUrl);
  const doFetch = fetchImpl || globalThis.fetch;

  let applyInFlight = false;

  function getStatus() {
    const state = loadState(statePath);
    const target = inspectInstallTarget({ installRoot, runningVersion, state });
    return buildStatusPayload(target, state);
  }

  function setPreferences({ autoCheck } = {}) {
    const state = loadState(statePath);
    state.autoCheck = Boolean(autoCheck);
    saveState(statePath, state);
    const target = inspectInstallTarget({ installRoot, runningVersion, state });
    return buildStatusPayload(target, state);
  }

  async function checkViaWebRedirect({ state, target, auto }) {
    if (!isTrustedDownloadUrl(webLatestUrl, { allowLoopback })) {
      return { ok: false, networkError: true, error: 'Untrusted update web URL.' };
    }
    try {
      const res = await doFetch(webLatestUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': `${UPDATE_REPO_NAME}/${runningVersion}`,
          Accept: 'text/html,application/xhtml+xml'
        },
        signal: AbortSignal.timeout(auto ? 4000 : 10000)
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location') || '';
        const parsedLoc = parseWebRedirectLocation(location);
        if (!parsedLoc) {
          // Redirected to /releases (no published release yet)
          if (/\/releases\/?(?:[?#].*)?$/.test(location)) {
            state.lastCheckedAt = Date.now();
            state.noRelease = true;
            state.latest = null;
            state.etag = '';
            saveState(statePath, state);
            return { ok: true, payload: buildStatusPayload(target, state, { noRelease: true, hasUpdate: false, source: 'web' }) };
          }
          return { ok: false, networkError: true, error: `Unexpected release redirect target: ${location || 'empty'}` };
        }

        const baseUrl = resolveBaseUrlFromRedirect(location, UPDATE_REPO_URL);
        let meta = null;
        if (state.latest && state.latest.tagName === parsedLoc.tagName && state.latest.body) {
          meta = {
            name: state.latest.name,
            publishedAt: state.latest.publishedAt,
            body: state.latest.body
          };
        } else if (atomFeedUrl && isTrustedDownloadUrl(atomFeedUrl, { allowLoopback })) {
          try {
            const atomRes = await doFetch(atomFeedUrl, {
              method: 'GET',
              headers: {
                'User-Agent': `${UPDATE_REPO_NAME}/${runningVersion}`,
                Accept: 'application/atom+xml,application/xml,text/xml'
              },
              signal: AbortSignal.timeout(auto ? 3000 : 5000)
            });
            if (atomRes.ok) {
              const xml = await atomRes.text();
              meta = parseReleaseAtomEntry(xml, parsedLoc.tagName);
            }
          } catch {
            // Atom metadata enrichment is strictly best-effort.
          }
        }

        const latest = buildDeterministicRelease(parsedLoc.tagName, parsedLoc.version, {
          baseUrl,
          name: meta?.name || parsedLoc.tagName,
          publishedAt: meta?.publishedAt || '',
          body: meta?.body || ''
        });
        state.lastCheckedAt = Date.now();
        state.noRelease = false;
        state.latest = latest;
        saveState(statePath, state);
        return { ok: true, payload: buildStatusPayload(target, state, { source: 'web' }) };
      }

      if (res.status === 200 || res.status === 404) {
        state.lastCheckedAt = Date.now();
        state.noRelease = true;
        state.latest = null;
        state.etag = '';
        saveState(statePath, state);
        return { ok: true, payload: buildStatusPayload(target, state, { noRelease: true, hasUpdate: false, source: 'web' }) };
      }

      return { ok: false, networkError: true, error: `Update check failed (HTTP ${res.status}).` };
    } catch (err) {
      return {
        ok: false,
        networkError: true,
        error: err?.name === 'TimeoutError'
          ? 'Update check timed out. Check your network or proxy settings.'
          : err?.message || 'Unable to reach GitHub Releases.'
      };
    }
  }

  async function checkViaApi({ state, target, force, auto }) {
    if (!isTrustedDownloadUrl(apiUrl, { allowLoopback })) {
      return {
        ok: false,
        payload: buildStatusPayload(target, state, {
          ok: false,
          networkError: true,
          error: 'Untrusted update API URL.'
        })
      };
    }

    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': `${UPDATE_REPO_NAME}/${runningVersion}`,
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (!force && state.etag) {
      headers['If-None-Match'] = state.etag;
    }

    try {
      const res = await doFetch(apiUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(auto ? 4000 : 10000)
      });

      if (res.status === 304) {
        state.lastCheckedAt = Date.now();
        saveState(statePath, state);
        return { ok: true, payload: buildStatusPayload(target, state, { notModified: true, source: 'api' }) };
      }

      if (res.status === 404) {
        state.lastCheckedAt = Date.now();
        state.noRelease = true;
        state.latest = null;
        state.etag = res.headers.get('etag') || '';
        saveState(statePath, state);
        return { ok: true, payload: buildStatusPayload(target, state, { noRelease: true, hasUpdate: false, source: 'api' }) };
      }

      if (res.status === 403 || res.status === 429) {
        return {
          ok: false,
          rateLimited: true,
          payload: buildStatusPayload(target, state, {
            ok: false,
            rateLimited: true,
            networkError: true,
            error: 'GitHub API rate limit reached. Try again later or open the Releases page directly.'
          })
        };
      }

      if (!res.ok) {
        return {
          ok: false,
          payload: buildStatusPayload(target, state, {
            ok: false,
            networkError: true,
            error: `Update check failed (HTTP ${res.status}).`
          })
        };
      }

      const json = await res.json();
      const parsed = parseReleaseJson(json, { allowLoopback });
      if (!parsed) {
        return {
          ok: false,
          payload: buildStatusPayload(target, state, {
            ok: false,
            error: 'Latest GitHub Release does not contain a valid semantic version tag.'
          })
        };
      }

      state.lastCheckedAt = Date.now();
      state.noRelease = false;
      state.latest = parsed;
      state.etag = res.headers.get('etag') || '';
      saveState(statePath, state);
      return { ok: true, payload: buildStatusPayload(target, state, { source: 'api' }) };
    } catch (err) {
      return {
        ok: false,
        payload: buildStatusPayload(target, state, {
          ok: false,
          networkError: true,
          error: err?.name === 'TimeoutError'
            ? 'Update check timed out. Check your network or proxy settings.'
            : err?.message || 'Unable to reach GitHub Releases.'
        })
      };
    }
  }

  async function checkForUpdate({ force = false, auto = false } = {}) {
    const state = loadState(statePath);
    const target = inspectInstallTarget({ installRoot, runningVersion, state });

    if (auto && !state.autoCheck) {
      return buildStatusPayload(target, state, { skipped: 'disabled' });
    }

    const now = Date.now();
    if (
      !force &&
      state.lastCheckedAt > 0 &&
      now - state.lastCheckedAt < AUTO_CHECK_INTERVAL_MS &&
      (state.latest || state.noRelease)
    ) {
      return buildStatusPayload(target, state, { fromCache: true });
    }

    // Production default: rate-limit-free GitHub web redirect + best-effort Atom feed,
    // falling back to REST API only if the web redirect fails.
    if (!explicitApiMode) {
      const webRes = await checkViaWebRedirect({ state, target, auto });
      if (webRes.ok) return webRes.payload;
      const apiRes = await checkViaApi({ state, target, force, auto });
      if (apiRes.ok) return apiRes.payload;
      return buildStatusPayload(target, state, {
        ok: false,
        networkError: true,
        error: webRes.error || apiRes.payload?.error || 'Unable to reach GitHub Releases.'
      });
    }

    // Explicit API test mode: hit configured apiUrl first, and if rate-limited with a web URL, fall back to web redirect.
    const apiRes = await checkViaApi({ state, target, force, auto });
    if (apiRes.ok) return apiRes.payload;
    if (apiRes.rateLimited && releaseWebUrl) {
      const webRes = await checkViaWebRedirect({ state, target, auto });
      if (webRes.ok) return webRes.payload;
    }
    return apiRes.payload;
  }

  async function downloadTrustedBuffer(url, maxBytes = MAX_DOWNLOAD_BYTES) {
    if (!isTrustedDownloadUrl(url, { allowLoopback })) {
      throw new Error(`Refusing untrusted download URL: ${url}`);
    }
    const res = await doFetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': `${UPDATE_REPO_NAME}/${runningVersion}`,
        Accept: 'application/octet-stream, application/json, */*'
      },
      signal: AbortSignal.timeout(30000)
    });
    if (res.url && !isTrustedDownloadUrl(res.url, { allowLoopback })) {
      throw new Error(`Refusing redirect to untrusted host: ${res.url}`);
    }
    if (!res.ok) {
      const err = new Error(`Download failed (HTTP ${res.status})`);
      err.status = res.status;
      throw err;
    }
    return readResponseWithLimit(res, maxBytes);
  }

  async function applyUpdate({ expectedVersion = '' } = {}) {
    if (applyInFlight) {
      return {
        ok: false,
        busy: true,
        error: 'An update is already in progress.'
      };
    }

    applyInFlight = true;
    try {
      const stateBefore = loadState(statePath);
      const target = inspectInstallTarget({ installRoot, runningVersion, state: stateBefore });
      if (!target.canSelfUpdate) {
        return {
          ok: false,
          blockReason: target.blockReason,
          installRoot: target.installRoot,
          driveLabel: target.driveLabel,
          error: formatBlockMessage(target.blockReason),
          status: buildStatusPayload(target, stateBefore)
        };
      }

      const exp = String(expectedVersion || '').trim().replace(/^[vV]/, '');
      const cachedMatches =
        stateBefore.latest && (!exp || compareSemver(stateBefore.latest.version, exp) === 0);

      let latest = cachedMatches ? stateBefore.latest : null;
      if (!latest) {
        const checked = await checkForUpdate({ force: true });
        if (!checked.ok || !checked.latest) {
          return {
            ok: false,
            networkError: Boolean(checked.networkError),
            error: checked.error || 'No release available to install.',
            status: checked
          };
        }
        latest = checked.latest;
      }

      if (exp && compareSemver(latest.version, exp) !== 0) {
        return {
          ok: false,
          error: `Requested version ${exp} does not match latest release ${latest.version}. Refresh and try again.`,
          status: getStatus()
        };
      }

      if (compareSemver(latest.version, target.installedVersion) <= 0) {
        return {
          ok: false,
          upToDate: true,
          error: `Already on latest version (${target.installedVersion}).`,
          status: getStatus()
        };
      }

      let extracted = null;
      let formatUsed = '';
      if (latest.assetUrl) {
        try {
          let expectedBundleSha256 = '';
          if (latest.assetSha256Url) {
            const shaBuf = await downloadTrustedBuffer(latest.assetSha256Url, 16 * 1024);
            const match = shaBuf.toString('utf8').match(/\b([a-fA-F0-9]{64})\b/);
            if (!match) throw new Error('Invalid SHA-256 sidecar file in release.');
            expectedBundleSha256 = match[1].toLowerCase();
          }
          const gzBuf = await downloadTrustedBuffer(latest.assetUrl, MAX_DOWNLOAD_BYTES);
          extracted = extractBundleFiles(gzBuf, {
            expectedVersion: latest.version,
            expectedBundleSha256
          });
          formatUsed = 'bundle';
        } catch (bundleErr) {
          if (bundleErr?.status === 404 && latest.tarballUrl) {
            const gzBuf = await downloadTrustedBuffer(latest.tarballUrl, MAX_DOWNLOAD_BYTES);
            extracted = extractTarGzFiles(gzBuf, { expectedVersion: latest.version });
            formatUsed = 'tarball';
          } else {
            throw bundleErr;
          }
        }
      } else if (latest.tarballUrl) {
        const gzBuf = await downloadTrustedBuffer(latest.tarballUrl, MAX_DOWNLOAD_BYTES);
        extracted = extractTarGzFiles(gzBuf, { expectedVersion: latest.version });
        formatUsed = 'tarball';
      } else {
        return {
          ok: false,
          error: 'Latest GitHub Release has no downloadable bundle or tarball.',
          status: getStatus()
        };
      }

      const applied = applyReleaseFiles(target.installRoot, extracted.files);
      const nextState = loadState(statePath);
      nextState.latest = latest;
      nextState.installs[target.installRoot] = {
        version: extracted.version,
        updatedAt: Date.now(),
        files: applied.shaMap
      };
      saveState(statePath, nextState);

      const finalStatus = getStatus();
      return {
        ok: true,
        fromVersion: target.installedVersion,
        toVersion: extracted.version,
        installRoot: target.installRoot,
        driveLabel: target.driveLabel,
        updatedCount: applied.updatedCount,
        formatUsed,
        restartRequired: true,
        status: finalStatus
      };
    } catch (err) {
      return {
        ok: false,
        rolledBack: Boolean(err?.rolledBack),
        error: err?.message || String(err),
        status: getStatus()
      };
    } finally {
      applyInFlight = false;
    }
  }

  return {
    statePath,
    getStatus,
    setPreferences,
    checkForUpdate,
    applyUpdate
  };
}
