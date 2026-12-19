#!/usr/bin/env node
/**
 * Deterministic release packager for agy-token-analytics GitHub Releases.
 *
 * Produces:
 *   - release-artifacts/agy-token-analytics-bundle.json.gz
 *   - release-artifacts/agy-token-analytics-bundle.json.gz.sha256
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { buildAll } from './build.mjs';
import { ENGINE_VERSION } from '../src/shared/pricing.mjs';
import {
  RUNTIME_RELEASE_FILES,
  UPDATE_BUNDLE_ASSET,
  UPDATE_BUNDLE_SHA256_ASSET,
  UPDATE_REPO_NAME,
  sha256Buffer
} from '../src/engine/updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');

export async function packReleaseBundle({
  rootDir = DEFAULT_ROOT,
  outDir = path.join(rootDir, 'release-artifacts'),
  skipBuildCheck = false,
  versionOverride = ''
} = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const plugin = JSON.parse(fs.readFileSync(path.join(rootDir, 'plugin.json'), 'utf8'));

  if (!versionOverride) {
    if (pkg.version !== plugin.version || pkg.version !== ENGINE_VERSION) {
      throw new Error(
        `Version mismatch: package.json=${pkg.version}, plugin.json=${plugin.version}, ENGINE_VERSION=${ENGINE_VERSION}`
      );
    }
  }
  const version = versionOverride || pkg.version;

  if (!skipBuildCheck) {
    const check = await buildAll({ rootDir, check: true });
    if (!check.ok) {
      throw new Error(`dist/ drift detected: ${check.drifts.join(', ')}. Run \`npm run build\` first.`);
    }
  }

  const files = {};
  for (const relPath of RUNTIME_RELEASE_FILES) {
    const fullPath = path.join(rootDir, ...relPath.split('/'));
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Missing runtime release file: ${relPath}`);
    }
    const buf = fs.readFileSync(fullPath);
    files[relPath] = {
      sha256: sha256Buffer(buf),
      size: buf.length,
      base64: buf.toString('base64')
    };
  }

  const payload = {
    schemaVersion: 1,
    name: UPDATE_REPO_NAME,
    version,
    builtAt: new Date().toISOString(),
    files
  };

  const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const gzBuf = zlib.gzipSync(jsonBuf, { level: 9 });
  const bundleSha256 = sha256Buffer(gzBuf);

  fs.mkdirSync(outDir, { recursive: true });
  const bundlePath = path.join(outDir, UPDATE_BUNDLE_ASSET);
  const shaPath = path.join(outDir, UPDATE_BUNDLE_SHA256_ASSET);
  fs.writeFileSync(bundlePath, gzBuf);
  fs.writeFileSync(shaPath, `${bundleSha256}  ${UPDATE_BUNDLE_ASSET}\n`, 'utf8');

  return {
    version,
    bundlePath,
    shaPath,
    bundleSha256,
    bundleBytes: gzBuf.length,
    rawJsonBytes: jsonBuf.length,
    fileCount: Object.keys(files).length
  };
}

const isDirectRun = typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  const res = await packReleaseBundle();
  console.log(
    `[pack:release] v${res.version}: ${res.fileCount} files -> ${path.relative(DEFAULT_ROOT, res.bundlePath)} ` +
      `(${(res.bundleBytes / 1024).toFixed(1)} KiB gz, sha256=${res.bundleSha256.slice(0, 12)}…)`
  );
}
