#!/usr/bin/env node
/**
 * Antigravity Token Analytics MCP App & CLI Stdio Server.
 * Bundled by scripts/build.mjs into dist/server.mjs with @modelcontextprotocol/sdk
 * inlined and node:* + ./engine.mjs kept external for zero runtime node_modules.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema
} from '@modelcontextprotocol/sdk/types.js';
import {
  ENGINE_VERSION,
  buildAnalyticsSummary,
  buildUsageReport,
  createPluginUpdater,
  createTokenAnalyticsEngine,
  encodeWirePayload
} from './engine.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const APP_RESOURCE_URI = 'ui://agy-token-analytics/app.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';

function parseCliArgs(argv) {
  const opts = {
    dataDir: '',
    htmlPath: '',
    conversationsDir: '',
    cliConversationsDir: '',
    configPath: '',
    pluginRoot: '',
    channel: 'stable'
  };
  const takeValue = (args, idx, prefix) => {
    const arg = args[idx];
    if (arg.startsWith(`${prefix}=`)) return { val: arg.slice(prefix.length + 1), step: 0 };
    if (arg === prefix && idx + 1 < args.length) return { val: args[idx + 1], step: 1 };
    return null;
  };
  for (let i = 0; i < argv.length; i += 1) {
    let m = takeValue(argv, i, '--data-dir') || takeValue(argv, i, '--data_dir');
    if (m) {
      opts.dataDir = m.val;
      i += m.step;
      continue;
    }
    m = takeValue(argv, i, '--html');
    if (m) {
      opts.htmlPath = m.val;
      i += m.step;
      continue;
    }
    m = takeValue(argv, i, '--conversations-dir') || takeValue(argv, i, '--conversations_dir');
    if (m) {
      opts.conversationsDir = m.val;
      i += m.step;
      continue;
    }
    m = takeValue(argv, i, '--cli-conversations-dir') || takeValue(argv, i, '--cli_conversations_dir');
    if (m) {
      opts.cliConversationsDir = m.val;
      i += m.step;
      continue;
    }
    m = takeValue(argv, i, '--config-path');
    if (m) {
      opts.configPath = m.val;
      i += m.step;
      continue;
    }
    m = takeValue(argv, i, '--plugin-root');
    if (m) {
      opts.pluginRoot = m.val;
      i += m.step;
      continue;
    }
    m = takeValue(argv, i, '--channel');
    if (m) {
      opts.channel = m.val === 'insiders' ? 'insiders' : 'stable';
      i += m.step;
    }
  }
  return opts;
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const resolvedHtmlPath = cli.htmlPath
    ? path.resolve(cli.htmlPath)
    : process.env.TOKEN_ANALYTICS_APP_HTML
      ? path.resolve(process.env.TOKEN_ANALYTICS_APP_HTML)
      : path.join(__dirname, 'app.html');

  const engine = createTokenAnalyticsEngine({
    dataDir: cli.dataDir,
    conversationsDir: cli.conversationsDir,
    cliConversationsDir: cli.cliConversationsDir,
    channel: cli.channel,
    configPath: cli.configPath,
    enableWatch: true
  });

  const updater = createPluginUpdater({
    dataDir: cli.dataDir,
    installRoot: cli.pluginRoot || process.env.PLUGIN_ROOT || path.resolve(__dirname, '..'),
    runningVersion: ENGINE_VERSION
  });

  const shutdown = () => {
    engine.close();
  };
  process.on('SIGINT', () => {
    shutdown();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    shutdown();
    process.exit(0);
  });
  process.stdin.on('end', () => {
    shutdown();
  });

  const server = new Server(
    {
      name: 'agy-token-analytics',
      version: ENGINE_VERSION
    },
    {
      capabilities: {
        resources: {},
        tools: {}
      }
    }
  );

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: APP_RESOURCE_URI,
        name: 'Token Analytics Dashboard',
        description: 'Interactive offline Token Analytics, prompt cache telemetry, and API cost dashboard.',
        mimeType: APP_MIME_TYPE,
        _meta: {
          ui: {
            prefersBorder: false
          }
        }
      }
    ]
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request.params?.uri;
    if (uri !== APP_RESOURCE_URI) {
      throw new Error(`Unknown resource URI: ${uri}`);
    }
    const html = await fs.promises.readFile(resolvedHtmlPath, 'utf8');
    return {
      contents: [
        {
          uri: APP_RESOURCE_URI,
          mimeType: APP_MIME_TYPE,
          text: html,
          _meta: {
            ui: {
              prefersBorder: false
            }
          }
        }
      ]
    };
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'open_usage',
        title: 'Token Analytics',
        description:
          'Open the interactive Token Analytics dashboard (offline read-only local SQLite scan, cache savings, hourly rhythm, API cost estimate, and /btw side-question deduplication).',
        inputSchema: {
          type: 'object',
          properties: {
            days: {
              type: 'integer',
              minimum: 1,
              maximum: 365,
              description: 'Initial time window in days (1, 7, 30, 90, or 365 for all). Default: 30.'
            },
            channel: {
              type: 'string',
              enum: ['stable', 'insiders'],
              description: 'Antigravity data channel. Default: stable.'
            },
            lang: {
              type: 'string',
              enum: ['zh', 'en'],
              description: 'Optional initial UI language override.'
            },
            scope: {
              type: 'string',
              enum: ['all', 'app', 'cli'],
              description: 'Optional data store scope filter.'
            },
            dates: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional list of YYYY-MM-DD dates for union filtering.'
            }
          },
          additionalProperties: false
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        _meta: {
          ui: {
            resourceUri: APP_RESOURCE_URI
          },
          'com.google.antigravity/ui': {
            entrypoints: [
              { type: 'global', title: 'Token Analytics' },
              { type: 'aux_pane', title: 'Token Analytics' }
            ]
          }
        }
      },
      {
        name: 'usage_report',
        title: 'Usage Report',
        description:
          'Return a concise Markdown + structured JSON token analytics report for App and CLI conversations (models, projects, sessions, daily trend, scenarios, low-cache warnings, or 24h hourly rhythm).',
        inputSchema: {
          type: 'object',
          properties: {
            view: {
              type: 'string',
              enum: ['overview', 'models', 'projects', 'sessions', 'daily', 'scenarios', 'low_cache', 'hourly'],
              description: 'Report view to render. Default: overview.'
            },
            days: {
              type: 'integer',
              minimum: 1,
              maximum: 365,
              description: 'Time window in days (1, 7, 30, 90, or 365 for all). Default: 30.'
            },
            scope: {
              type: 'string',
              enum: ['all', 'app', 'cli'],
              description: 'Store scope filter. Default: all.'
            },
            dates: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional YYYY-MM-DD dates for union filtering.'
            },
            project: {
              type: 'string',
              description: 'Optional case-insensitive project name substring filter.'
            },
            model: {
              type: 'string',
              description: 'Optional case-insensitive model name substring filter.'
            },
            metric: {
              type: 'string',
              enum: ['weighted', 'cost', 'total', 'billable', 'calls'],
              description: 'Ranking metric. Default: weighted.'
            },
            limit: {
              type: 'integer',
              minimum: 1,
              maximum: 100,
              description: 'Maximum rows to include. Default: 15.'
            },
            channel: {
              type: 'string',
              enum: ['stable', 'insiders']
            },
            force: {
              oneOf: [{ type: 'boolean' }, { type: 'string', enum: ['hard'] }]
            }
          },
          additionalProperties: false
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      {
        name: 'query_usage',
        title: 'Query Token Analytics',
        description: 'App-only tool returning the compact Wire v2 Token Analytics dataset.',
        inputSchema: {
          type: 'object',
          properties: {
            days: { type: 'integer', minimum: 1, maximum: 36500 },
            force: { oneOf: [{ type: 'boolean' }, { type: 'string', enum: ['hard'] }] },
            channel: { type: 'string', enum: ['stable', 'insiders'] },
            scope: { type: 'string', enum: ['all', 'app', 'cli'] },
            dates: { type: 'array', items: { type: 'string' } },
            ifNoneMatchRev: { type: 'string' },
            format: { type: 'string', enum: ['wire', 'full'] }
          },
          additionalProperties: false
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        _meta: {
          ui: {
            visibility: ['app']
          }
        }
      },
      {
        name: 'save_pricing',
        title: 'Save Custom Token Pricing',
        description: 'App-only tool saving custom $/1M API pricing overrides to local config.json.',
        inputSchema: {
          type: 'object',
          properties: {
            overrides: {
              type: 'object',
              description: 'Map of model match string to { in, cache, out } USD per 1M tokens.'
            }
          },
          required: ['overrides'],
          additionalProperties: false
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        _meta: {
          ui: {
            visibility: ['app']
          }
        }
      },
      {
        name: 'manage_update',
        title: 'Manage Plugin Updates',
        description:
          'App-only tool to check GitHub Releases for agy-token-analytics updates, toggle 12h auto-check, and apply verified in-place updates to the current plugin install directory.',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['status', 'check', 'apply', 'set_prefs'],
              description: 'Update action to perform.'
            },
            force: {
              type: 'boolean',
              description: 'Bypass 12-hour check cache when action is check.'
            },
            auto: {
              type: 'boolean',
              description: 'Mark check as silent background auto-check.'
            },
            autoCheck: {
              type: 'boolean',
              description: 'Enable or disable automatic background update checks.'
            },
            expectedVersion: {
              type: 'string',
              description: 'Optional semantic version confirmation guard when action is apply.'
            }
          },
          required: ['action'],
          additionalProperties: false
        },
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true
        },
        _meta: {
          ui: {
            visibility: ['app']
          }
        }
      }
    ]
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params?.name;
    const args =
      request.params?.arguments && typeof request.params.arguments === 'object'
        ? request.params.arguments
        : {};

    try {
      if (name === 'open_usage') {
        const rangeDays = Number.isInteger(args.days) && args.days > 0 ? Math.min(365, args.days) : 30;
        const reqChannel = args.channel === 'insiders' ? 'insiders' : cli.channel;
        const payload = await engine.queryTokenAnalytics({
          maxDays: 365,
          force: false,
          channel: reqChannel,
          scope: args.scope,
          dates: args.dates
        });
        const summary = buildAnalyticsSummary(payload, {
          days: rangeDays,
          scope: args.scope,
          dates: args.dates
        });
        const report = buildUsageReport(payload, {
          view: 'overview',
          days: rangeDays,
          scope: args.scope,
          dates: args.dates,
          limit: 5
        });
        return {
          content: [{ type: 'text', text: report.markdown }],
          structuredContent: summary
        };
      }

      if (name === 'usage_report') {
        const rangeDays = Number.isInteger(args.days) && args.days > 0 ? Math.min(365, args.days) : 30;
        const reqChannel = args.channel === 'insiders' ? 'insiders' : cli.channel;
        const force = args.force === 'hard' ? 'hard' : Boolean(args.force);
        const payload = await engine.queryTokenAnalytics({
          maxDays: 365,
          force,
          channel: reqChannel,
          scope: args.scope,
          dates: args.dates
        });
        const report = buildUsageReport(payload, {
          view: args.view || 'overview',
          days: rangeDays,
          scope: args.scope,
          dates: args.dates,
          project: args.project || '',
          model: args.model || '',
          metric: args.metric || 'weighted',
          limit: args.limit || 15
        });
        return {
          content: [{ type: 'text', text: report.markdown }],
          structuredContent: {
            view: report.view,
            rangeDays: report.rangeDays,
            scope: report.scope,
            metric: report.metric,
            elapsedMs: payload.elapsedMs,
            stats: payload.stats,
            ...report.data
          }
        };
      }

      if (name === 'query_usage') {
        const maxDays = Number.isInteger(args.days) && args.days > 0 ? args.days : 365;
        const force = args.force === 'hard' ? 'hard' : Boolean(args.force);
        const reqChannel = args.channel === 'insiders' ? 'insiders' : cli.channel;
        const payload = await engine.queryTokenAnalytics({
          maxDays,
          force,
          channel: reqChannel,
          scope: args.scope,
          dates: args.dates
        });
        if (force !== 'hard' && args.ifNoneMatchRev && args.ifNoneMatchRev === payload.rev) {
          return {
            content: [{ type: 'text', text: `Unchanged (rev ${payload.rev}) in ${payload.elapsedMs}ms.` }],
            structuredContent: {
              wireVersion: 2,
              unchanged: true,
              rev: payload.rev,
              elapsedMs: payload.elapsedMs,
              stats: payload.stats
            }
          };
        }
        const out = args.format === 'full' ? payload : encodeWirePayload(payload);
        return {
          content: [
            {
              type: 'text',
              text: `Scanned ${payload.stats.scannedDbs}/${payload.stats.dbCount} DBs (${payload.stats.totalCalls} calls) in ${payload.elapsedMs}ms.`
            }
          ],
          structuredContent: out
        };
      }

      if (name === 'save_pricing') {
        const saved = engine.saveCustomPricing(args.overrides || {});
        const payload = await engine.queryTokenAnalytics({ maxDays: 365, force: false, channel: cli.channel });
        const modelList = [...new Set(payload.facts.map((f) => f.model))];
        const cfgInfo = engine.getPricingConfig(modelList);
        return {
          content: [{ type: 'text', text: `Saved custom pricing overrides to ${saved.writablePath}.` }],
          structuredContent: cfgInfo
        };
      }

      if (name === 'manage_update') {
        const action = String(args.action || 'status');
        let result;
        if (action === 'check') {
          result = await updater.checkForUpdate({ force: Boolean(args.force), auto: Boolean(args.auto) });
        } else if (action === 'set_prefs') {
          result = updater.setPreferences({ autoCheck: args.autoCheck !== false });
        } else if (action === 'apply') {
          result = await updater.applyUpdate({
            expectedVersion: typeof args.expectedVersion === 'string' ? args.expectedVersion : ''
          });
        } else {
          result = updater.getStatus();
        }
        const summary =
          action === 'apply'
            ? result.ok
              ? `Updated ${result.fromVersion} -> ${result.toVersion} in ${result.installRoot} (${result.updatedCount} files, ${result.formatUsed}). Restart MCP server to load new backend.`
              : `Update failed: ${result.error || result.blockReason || 'unknown error'}`
            : result.hasUpdate && result.latest
              ? `Update available: v${result.installedVersion} -> v${result.latest.version} (${result.installRoot}).`
              : result.error
                ? `Update status: ${result.error}`
                : `agy-token-analytics v${result.installedVersion} (${result.installRoot}) — up to date.`;
        return {
          isError: action === 'apply' && !result.ok && !result.upToDate,
          content: [{ type: 'text', text: summary }],
          structuredContent: result
        };
      }

      return {
        isError: true,
        content: [{ type: 'text', text: `Unknown tool: ${name}` }]
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: err?.message || String(err) }]
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`[agy-token-analytics] fatal: ${err?.stack || err}\n`);
  process.exit(1);
});
