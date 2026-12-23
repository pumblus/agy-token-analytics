/**
 * Standalone CLI entry module bundled to dist/cli.mjs (zero runtime npm deps).
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENGINE_VERSION,
  buildUsageReport,
  createPluginUpdater,
  createTokenAnalyticsEngine,
  encodeWirePayload,
  formatCompactTokens,
  formatUsd
} from '../engine/index.mjs';
import { formatStatuslineSnippet, refreshQuotaCache, runStatusline } from './statusline.mjs';
import { runInteractiveTui } from './tui.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_HTML_PATH = path.resolve(__dirname, 'app.html');
const LOGO_SVG_PATH = path.resolve(__dirname, '../assets/logo.svg');

function parseArgs(argv) {
  const opts = {
    view: 'overview',
    days: 30,
    scope: 'all',
    metric: 'weighted',
    project: '',
    model: '',
    limit: 15,
    channel: 'stable',
    dataDir: '',
    conversationsDir: '',
    cliConversationsDir: '',
    configPath: '',
    pluginRoot: '',
    checkUpdate: false,
    update: false,
    force: false,
    json: false,
    serve: false,
    port: 4789,
    statusline: false,
    refreshQuotaCache: false,
    lines: 1,
    printStatuslineCmd: false,
    tui: false,
    once: false,
    cols: 0,
    noColor: Boolean(process.env.NO_COLOR || (!process.stdout.isTTY && !argv.includes('--statusline'))),
    help: false,
    version: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const key = eq >= 0 ? a.slice(0, eq) : a;
    const nextVal = () => (eq >= 0 ? a.slice(eq + 1) : argv[++i] || '');

    if (key === '-h' || key === '--help') opts.help = true;
    else if (key === '-v' || key === '--version') opts.version = true;
    else if (key === '--models') opts.view = 'models';
    else if (key === '--projects') opts.view = 'projects';
    else if (key === '--sessions') opts.view = 'sessions';
    else if (key === '--daily') opts.view = 'daily';
    else if (key === '--scenarios') opts.view = 'scenarios';
    else if (key === '--low-cache') opts.view = 'low_cache';
    else if (key === '--hourly') opts.view = 'hourly';
    else if (key === '--view') opts.view = nextVal();
    else if (key === '--days') opts.days = Number(nextVal()) || 30;
    else if (key === '--scope') opts.scope = nextVal() || 'all';
    else if (key === '--metric') opts.metric = nextVal() || 'weighted';
    else if (key === '--project') opts.project = nextVal();
    else if (key === '--model') opts.model = nextVal();
    else if (key === '--limit') opts.limit = Number(nextVal()) || 15;
    else if (key === '--channel') opts.channel = nextVal() === 'insiders' ? 'insiders' : 'stable';
    else if (key === '--data-dir') opts.dataDir = nextVal();
    else if (key === '--conversations-dir') opts.conversationsDir = nextVal();
    else if (key === '--cli-conversations-dir') opts.cliConversationsDir = nextVal();
    else if (key === '--config-path') opts.configPath = nextVal();
    else if (key === '--plugin-root') opts.pluginRoot = nextVal();
    else if (key === '--check-update') opts.checkUpdate = true;
    else if (key === '--update') opts.update = true;
    else if (key === '--force') opts.force = true;
    else if (key === '--hard') opts.force = 'hard';
    else if (key === '--json') opts.json = true;
    else if (key === '--serve') opts.serve = true;
    else if (key === '--port') opts.port = Number(nextVal()) || 0;
    else if (key === '--statusline') opts.statusline = true;
    else if (key === '--refresh-quota-cache') opts.refreshQuotaCache = true;
    else if (key === '--lines') opts.lines = Number(nextVal()) || 1;
    else if (key === '--print-statusline-cmd') opts.printStatuslineCmd = true;
    else if (key === '--tui') opts.tui = true;
    else if (key === '--once') opts.once = true;
    else if (key === '--cols') opts.cols = Number(nextVal()) || 0;
    else if (key === '--no-color') opts.noColor = true;
  }
  return opts;
}

function ansi(code, text, enabled) {
  return enabled ? `\x1b[${code}m${text}\x1b[0m` : String(text);
}

function pad(str, width, right = false) {
  const s = String(str ?? '');
  if (s.length >= width) return s.slice(0, width);
  const gap = ' '.repeat(width - s.length);
  return right ? gap + s : s + gap;
}

function sparkline(vals) {
  const ticks = '▁▂▃▄▅▆▇█';
  const max = Math.max(1, ...vals);
  return vals.map((v) => (v <= 0 ? '·' : ticks[Math.min(7, Math.floor((v / max) * 7.99))])).join('');
}

function renderPrettyOverview(report, payload, color) {
  const b = (s) => ansi('1', s, color);
  const dim = (s) => ansi('2', s, color);
  const ember = (s) => ansi('38;5;173', s, color);
  const sage = (s) => ansi('38;5;71', s, color);
  const cyan = (s) => ansi('38;5;74', s, color);

  const t = report.data.totals;
  const cacheRate = t.inTok + t.cacheRead > 0 ? ((t.cacheRead / (t.inTok + t.cacheRead)) * 100).toFixed(1) : '--';
  const rangeStr = report.rangeDays >= 365 ? 'All Time' : `Last ${report.rangeDays}d`;
  const scopeStr = report.scope === 'all' ? 'App + CLI' : report.scope.toUpperCase();

  const out = [];
  out.push('');
  out.push(
    `${b(ember('◆'))} ${b('agy-token-analytics')} ${dim(`v${ENGINE_VERSION} · ${rangeStr} · ${scopeStr} · ${payload.stats.scannedDbs} DBs · ${payload.elapsedMs}ms`)}`
  );
  out.push(dim('─'.repeat(72)));

  out.push(
    `  ${dim('EQUIV. COST')}   ${b(formatCompactTokens(t.weighted).padEnd(10))}` +
      `${dim('EST. API')}      ${b(ember(formatUsd(t.costUsd, { mode: 'exact' }).padEnd(12)))}` +
      `${dim('CACHE SAVED')}   ${b(sage(formatUsd(t.cacheSavedUsd, { mode: 'exact' })))}`
  );
  out.push(
    `  ${dim('TOTAL TOKENS')}  ${b(formatCompactTokens(t.total).padEnd(10))}` +
      `${dim('CACHE HIT')}     ${b(sage(`${cacheRate}%`.padEnd(12)))}` +
      `${dim('CALLS')}         ${b(t.calls.toLocaleString('en-US'))}`
  );

  const d14 = [...(report.data.daily || [])].reverse();
  if (d14.length > 0) {
    const sp = sparkline(d14.map((d) => (report.metric === 'cost' ? d.costUsd : d.weighted)));
    out.push(`  ${dim('14D TREND')}     ${cyan(sp)}  ${dim(`${d14[0].date.slice(5)} → ${d14[d14.length - 1].date.slice(5)}`)}`);
  }

  if (report.data.models?.length) {
    out.push('');
    out.push(b('  TOP MODELS'));
    out.push(dim(`  ${pad('MODEL', 28)} ${pad('CALLS', 7, true)} ${pad('CACHE', 7, true)} ${pad('EQUIV.', 9, true)} ${pad('EST. API', 10, true)} ${pad('SAVED', 9, true)}`));
    for (const m of report.data.models) {
      out.push(
        `  ${pad(m.model, 28)} ${pad(m.calls, 7, true)} ${pad(`${m.cacheRatePct ?? '--'}%`, 7, true)} ${pad(formatCompactTokens(m.weighted), 9, true)} ${pad(formatUsd(m.costUsd, { mode: 'pill' }), 10, true)} ${sage(pad(formatUsd(m.cacheSavedUsd, { mode: 'pill' }), 9, true))}`
      );
    }
  }

  if (report.data.projects?.length) {
    out.push('');
    out.push(b('  TOP PROJECTS'));
    out.push(dim(`  ${pad('PROJECT', 28)} ${pad('SESS', 7, true)} ${pad('CACHE', 7, true)} ${pad('EQUIV.', 9, true)} ${pad('EST. API', 10, true)}`));
    for (const p of report.data.projects) {
      out.push(
        `  ${pad(p.project, 28)} ${pad(p.sessionCount, 7, true)} ${pad(`${p.cacheRatePct ?? '--'}%`, 7, true)} ${pad(formatCompactTokens(p.weighted), 9, true)} ${pad(formatUsd(p.costUsd, { mode: 'pill' }), 10, true)}`
      );
    }
  }

  if (report.data.lowCacheCount > 0) {
    out.push('');
    out.push(
      `  ${ansi('33', `! ${report.data.lowCacheCount} session(s) have <80% cache hit rate (>=200k uncached input).`, color)} ${dim('Run with --low-cache')}`
    );
  }
  out.push('');
  return out.join('\n');
}

function isAllowedLocalOrigin(origin) {
  if (!origin) return true;
  return /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(String(origin));
}

function startLocalServer(engine, opts, updater) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && (url.pathname === '/favicon.ico' || url.pathname === '/favicon.svg')) {
      try {
        const svg = fs.readFileSync(LOGO_SVG_PATH, 'utf8');
        res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' });
        res.end(svg);
      } catch {
        res.writeHead(204);
        res.end();
      }
      return;
    }

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      try {
        const html = fs.readFileSync(APP_HTML_PATH, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Failed to load dashboard HTML: ${err?.message || err}`);
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/usage') {
      try {
        const days = Math.min(36500, Math.max(1, Number(url.searchParams.get('days')) || 365));
        const forceParam = url.searchParams.get('force');
        const force = forceParam === 'hard' ? 'hard' : forceParam === '1' || forceParam === 'true';
        const ifNoneMatch = url.searchParams.get('ifNoneMatchRev') || '';
        const payload = await engine.queryTokenAnalytics({
          maxDays: days,
          force,
          channel: url.searchParams.get('channel') === 'insiders' ? 'insiders' : opts.channel
        });
        if (force !== 'hard' && ifNoneMatch && ifNoneMatch === payload.rev) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              wireVersion: 2,
              unchanged: true,
              rev: payload.rev,
              elapsedMs: payload.elapsedMs,
              stats: payload.stats
            })
          );
          return;
        }
        const wire = encodeWirePayload(payload);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(wire));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err?.message || String(err) }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/pricing') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 1024 * 64) req.destroy();
      });
      req.on('end', async () => {
        try {
          const parsed = JSON.parse(body || '{}');
          engine.saveCustomPricing(parsed.overrides || {});
          const payload = await engine.queryTokenAnalytics({ maxDays: 365, force: false, channel: opts.channel });
          const modelList = [...new Set(payload.facts.map((f) => f.model))];
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(engine.getPricingConfig(modelList)));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: err?.message || String(err) }));
        }
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/update') {
      try {
        const action = url.searchParams.get('action') || 'status';
        const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
        const auto = url.searchParams.get('auto') === '1' || url.searchParams.get('auto') === 'true';
        const payload =
          action === 'check'
            ? await updater.checkForUpdate({ force, auto })
            : updater.getStatus();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(payload));
      } catch (err) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/update') {
      if (!isAllowedLocalOrigin(req.headers.origin)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Cross-origin update requests are forbidden.' }));
        return;
      }
      let body = '';
      let tooLarge = false;
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 16 * 1024) {
          tooLarge = true;
          req.destroy();
        }
      });
      req.on('end', async () => {
        if (tooLarge) return;
        try {
          const parsed = JSON.parse(body || '{}');
          const action = String(parsed?.action || 'status');
          let result;
          if (action === 'check') {
            result = await updater.checkForUpdate({
              force: Boolean(parsed.force),
              auto: Boolean(parsed.auto)
            });
          } else if (action === 'set_prefs') {
            result = updater.setPreferences({ autoCheck: parsed.autoCheck !== false });
          } else if (action === 'apply') {
            result = await updater.applyUpdate({
              expectedVersion: typeof parsed.expectedVersion === 'string' ? parsed.expectedVersion : ''
            });
          } else {
            result = updater.getStatus();
          }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
        }
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  });

  server.listen(opts.port, '127.0.0.1', () => {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : opts.port;
    console.log(`agy-token-analytics dashboard listening at http://127.0.0.1:${port}`);
    console.log('Press Ctrl+C to stop.');
  });

  const stop = () => {
    server.close(() => {
      engine.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

function printHelp() {
  console.log(`agy-token-analytics v${ENGINE_VERSION} — Ultra-fast local offline Token Analytics for Antigravity

Usage:
  agy-token-analytics [options]

Views:
  --models              Breakdown by model & quota pool
  --projects            Breakdown by workspace project
  --sessions            Heaviest root sessions with subagent rollups
  --daily               Daily usage, cache hit, and cost trend
  --scenarios           Breakdown by scenario (tools, subagent, planning, memory, chat)
  --low-cache           Audit sessions with <80% prompt cache hit rate
  --hourly              24-hour circadian activity distribution
  --view=<name>         Explicit view name (default: overview)

AGY CLI Native Integration:
  --statusline          Fast (<3ms cached) status line bar for agy settings.json
  --lines=<1|2>         Status line height (default: 1)
  --print-statusline-cmd Print copy-paste /statusline & settings.json snippet
  --tui                 Live interactive terminal dashboard (auto narrow/wide layout)
  --once [--cols=<n>]   Print a single TUI frame and exit

Filters & Output:
  --days=<n>            1, 7, 30, 90, or 365 for all (default: 30)
  --scope=<all|app|cli> Store scope filter (default: all)
  --metric=<m>          weighted | cost | total | billable | calls
  --project=<substr>    Filter by project name substring
  --model=<substr>      Filter by model name substring
  --limit=<n>           Row limit (default: 15)
  --json                Emit structured JSON
  --no-color            Disable ANSI colors
  --force / --hard      Incremental refresh / full cache rebuild

Interactive Web UI:
  --serve [--port=4789] Launch local interactive dashboard on 127.0.0.1

Updates:
  --check-update        Check GitHub Releases for a newer version
  --update              Download & verify latest release into current install dir
  --plugin-root=<dir>   Override detected plugin install directory
`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.version) {
    console.log(ENGINE_VERSION);
    return;
  }
  if (opts.printStatuslineCmd) {
    console.log(formatStatuslineSnippet(path.resolve(__dirname, '../bin/cli.mjs')));
    return;
  }
  if (opts.refreshQuotaCache) {
    await refreshQuotaCache(opts.dataDir);
    return;
  }
  if (opts.statusline) {
    await runStatusline(opts, path.resolve(__dirname, '../bin/cli.mjs'));
    return;
  }

  const updater = createPluginUpdater({
    dataDir: opts.dataDir,
    installRoot: opts.pluginRoot || process.env.PLUGIN_ROOT || path.resolve(__dirname, '..'),
    runningVersion: ENGINE_VERSION
  });

  if (opts.checkUpdate) {
    const res = await updater.checkForUpdate({ force: true });
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else if (!res.ok) {
      console.error(`[update] ${res.error || 'Update check failed'}`);
      process.exitCode = 1;
    } else if (res.hasUpdate && res.latest) {
      console.log(`Update available: v${res.installedVersion} -> v${res.latest.version}`);
      console.log(`Install path:     ${res.installRoot} (${res.driveLabel})`);
      console.log(`Release URL:      ${res.latest.htmlUrl}`);
    } else if (res.noRelease) {
      console.log(`No GitHub Release published yet (current: v${res.installedVersion}, path: ${res.installRoot}).`);
    } else {
      console.log(`Up to date: v${res.installedVersion} (${res.installRoot})`);
    }
    return;
  }

  if (opts.update) {
    const res = await updater.applyUpdate();
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.ok) {
      console.log(`Updated agy-token-analytics: v${res.fromVersion} -> v${res.toVersion}`);
      console.log(`Install path: ${res.installRoot} (${res.driveLabel})`);
      console.log(`Files updated: ${res.updatedCount} (${res.formatUsed}). Restart any running MCP server/dashboard.`);
    } else if (res.upToDate) {
      console.log(res.error);
    } else {
      console.error(`[update] ${res.error || res.blockReason || 'Update failed'}`);
      process.exitCode = 1;
    }
    if (!res.ok && !res.upToDate) process.exitCode = 1;
    return;
  }

  const engine = createTokenAnalyticsEngine({
    dataDir: opts.dataDir,
    conversationsDir: opts.conversationsDir,
    cliConversationsDir: opts.cliConversationsDir,
    channel: opts.channel,
    configPath: opts.configPath,
    enableWatch: opts.serve || (opts.tui && !opts.once)
  });

  if (opts.serve) {
    startLocalServer(engine, opts, updater);
    return;
  }

  if (opts.tui) {
    try {
      await runInteractiveTui(engine, opts);
    } finally {
      if (opts.once) engine.close();
    }
    return;
  }

  try {
    const payload = await engine.queryTokenAnalytics({
      maxDays: opts.days >= 365 ? 36500 : 365,
      force: opts.force,
      channel: opts.channel,
      scope: opts.scope
    });
    const report = buildUsageReport(payload, {
      view: opts.view,
      days: opts.days,
      scope: opts.scope,
      project: opts.project,
      model: opts.model,
      metric: opts.metric,
      limit: opts.limit
    });
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            version: ENGINE_VERSION,
            elapsedMs: payload.elapsedMs,
            stats: payload.stats,
            ...report
          },
          null,
          2
        )
      );
    } else if (opts.view === 'overview') {
      console.log(renderPrettyOverview(report, payload, !opts.noColor));
    } else {
      console.log(`\n${report.markdown}\n`);
    }
  } finally {
    engine.close();
  }
}

main().catch((err) => {
  console.error(`[agy-token-analytics] ${err?.message || err}`);
  process.exit(1);
});
