#!/usr/bin/env node
/**
 * Deterministic zero-runtime-dependency bundler for agy-token-analytics.
 *
 * Outputs in dist/:
 *   1. dist/engine.mjs  - Core engine + shared modules (only node:* external)
 *   2. dist/worker.mjs  - Worker thread entry (only node:* external)
 *   3. dist/server.mjs  - MCP stdio server + inlined @modelcontextprotocol/sdk
 *   4. dist/cli.mjs     - Standalone CLI, statusline, live TUI & --serve server
 *   5. dist/app.html    - Self-contained MCP App HTML (<10 MiB, zero external URLs)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');

export const MAX_APP_HTML_BYTES = 10 * 1024 * 1024;

export function validateAppCss(cssText) {
  const errors = [];
  const uncommented = String(cssText || '').replace(/\/\*[\s\S]*?\*\//g, '');
  if (/@import\b|url\(\s*['"]?https?:/i.test(uncommented)) {
    errors.push('External CSS @import or http(s) url() is forbidden (strict MCP App CSP)');
  }
  return errors;
}

export function validateAppHtml(htmlText) {
  const errors = [];
  const bytes = Buffer.byteLength(htmlText, 'utf8');
  if (bytes === 0) errors.push('Generated app.html is empty');
  else if (bytes >= MAX_APP_HTML_BYTES) errors.push(`app.html (${bytes}B) exceeds 10 MiB MCP App limit`);
  if (/<script\b[^>]*\bsrc\s*=/i.test(htmlText)) errors.push('External <script src=...> is forbidden');
  if (/<link\b[^>]*\bhref\s*=/i.test(htmlText)) errors.push('External <link href=...> is forbidden');
  if (/\son(?:click|change|input|mouseover|mouseout)\s*=/i.test(htmlText)) {
    errors.push('Inline DOM event attributes are forbidden under strict CSP');
  }
  return errors;
}

function escapeInlineScript(jsCode) {
  return jsCode.replace(/<\/(script)/gi, '<\\/$1');
}

function escapeInlineStyle(cssCode) {
  return cssCode.replace(/<\/(style)/gi, '<\\/$1');
}

export async function buildAll({ rootDir = DEFAULT_ROOT, check = false } = {}) {
  const distDir = path.join(rootDir, 'dist');

  // 1. Engine bundle
  const engineRes = await esbuild.build({
    entryPoints: [path.join(rootDir, 'src/engine/index.mjs')],
    bundle: true,
    platform: 'node',
    target: ['node22'],
    format: 'esm',
    external: ['node:*'],
    minify: true,
    legalComments: 'none',
    write: false
  });

  // 2. Worker bundle
  const workerRes = await esbuild.build({
    entryPoints: [path.join(rootDir, 'src/engine/worker.mjs')],
    bundle: true,
    platform: 'node',
    target: ['node22'],
    format: 'esm',
    external: ['node:*'],
    minify: true,
    legalComments: 'none',
    write: false
  });

  // 3. MCP Server bundle (keeps node:* and ./engine.mjs external)
  const serverRes = await esbuild.build({
    entryPoints: [path.join(rootDir, 'src/server/server.mjs')],
    bundle: true,
    platform: 'node',
    target: ['node22'],
    format: 'esm',
    external: ['node:*', './engine.mjs'],
    minify: true,
    legalComments: 'none',
    write: false
  });

  // 4. CLI bundle (statusline + live TUI + --serve; zero external runtime deps)
  const cliRes = await esbuild.build({
    entryPoints: [path.join(rootDir, 'src/cli/cli.mjs')],
    bundle: true,
    platform: 'node',
    target: ['node22'],
    format: 'esm',
    external: ['node:*', '../engine/index.mjs'],
    plugins: [
      {
        name: 'rewrite-engine-import',
        setup(build) {
          build.onResolve({ filter: /^\.\.\/engine\/index\.mjs$/ }, () => ({
            path: './engine.mjs',
            external: true
          }));
        }
      }
    ],
    minify: true,
    legalComments: 'none',
    write: false
  });

  // 4. Browser UI bundle
  const uiRes = await esbuild.build({
    entryPoints: [path.join(rootDir, 'src/ui/main.js')],
    bundle: true,
    platform: 'browser',
    target: ['es2022'],
    format: 'iife',
    minify: true,
    legalComments: 'none',
    write: false
  });
  const bundledJs = uiRes.outputFiles[0].text.trim();

  const rawCss = fs.readFileSync(path.join(rootDir, 'src/ui/styles.css'), 'utf8');
  const cssErrors = validateAppCss(rawCss);
  if (cssErrors.length) throw new Error(`CSS validation failed:\n- ${cssErrors.join('\n- ')}`);
  const cssRes = await esbuild.transform(rawCss, { loader: 'css', minify: true, legalComments: 'none' });
  const minifiedCss = cssRes.code.trim();

  const appHtml =
    '<!DOCTYPE html>\n' +
    '<html lang="zh-CN">\n' +
    '<head>\n' +
    '<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">\n' +
    '<title>Token Analytics</title>\n' +
    `<style>${escapeInlineStyle(minifiedCss)}</style>\n` +
    '</head>\n' +
    '<body>\n' +
    '<main id="ta-app" aria-label="Token Analytics"></main>\n' +
    `<script>${escapeInlineScript(bundledJs)}</script>\n` +
    '</body>\n' +
    '</html>\n';

  const htmlErrors = validateAppHtml(appHtml);
  if (htmlErrors.length) throw new Error(`HTML validation failed:\n- ${htmlErrors.join('\n- ')}`);

  const outputs = [
    { name: 'dist/engine.mjs', content: engineRes.outputFiles[0].text },
    { name: 'dist/worker.mjs', content: workerRes.outputFiles[0].text },
    { name: 'dist/server.mjs', content: serverRes.outputFiles[0].text },
    { name: 'dist/cli.mjs', content: cliRes.outputFiles[0].text },
    { name: 'dist/app.html', content: appHtml }
  ];

  const drifts = [];
  const artifacts = [];
  for (const out of outputs) {
    const filePath = path.join(rootDir, out.name);
    const bytes = Buffer.byteLength(out.content, 'utf8');
    if (check) {
      const prev = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
      if (prev !== out.content) drifts.push(prev === null ? `missing ${out.name}` : `drifted ${out.name}`);
    } else {
      fs.mkdirSync(distDir, { recursive: true });
      const prev = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
      if (prev !== out.content) fs.writeFileSync(filePath, out.content, 'utf8');
    }
    artifacts.push({ name: out.name, bytes });
  }

  return { ok: drifts.length === 0, check, drifts, artifacts };
}

const isDirectRun = typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  const check = process.argv.includes('--check');
  const res = await buildAll({ check });
  if (check && !res.ok) {
    console.error(`[build] Drift detected: ${res.drifts.join(', ')}. Run \`npm run build\`.`);
    process.exit(1);
  }
  console.log(
    `[build] ${check ? 'Verified' : 'Built'} ${res.artifacts.length} artifacts:`,
    res.artifacts.map((a) => `${a.name} (${(a.bytes / 1024).toFixed(1)} KiB)`).join(', ')
  );
}
