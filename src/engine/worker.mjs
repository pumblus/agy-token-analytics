/**
 * Worker thread for parallel cold/batch SQLite trajectory parsing.
 * Exits automatically after completing the assigned chunk.
 */

import { parentPort, workerData } from 'node:worker_threads';
import { ensureSqliteDatabaseSync } from './sqlite-io.mjs';
import { compactParsedDb, parseConversationDetailDb } from './parser.mjs';

async function run() {
  const DatabaseSync = await ensureSqliteDatabaseSync();
  if (!DatabaseSync) {
    parentPort.postMessage({ ok: false, error: 'node:sqlite unavailable in worker' });
    return;
  }
  const items = Array.isArray(workerData?.items) ? workerData.items : [];
  const results = new Array(items.length);
  for (let i = 0; i < items.length; i += 1) {
    const { dbPath, store, sigInfo } = items[i];
    const raw = parseConversationDetailDb(DatabaseSync, dbPath, sigInfo, null);
    if (raw.ok) {
      const compact = compactParsedDb(raw);
      results[i] = {
        ok: true,
        dbPath,
        store,
        sig: sigInfo.sig,
        mtimeMs: sigInfo.mtimeMs || 0,
        compact
      };
    } else {
      results[i] = {
        ok: false,
        dbPath,
        store,
        dbId: raw.dbId,
        error: raw.error
      };
    }
  }
  parentPort.postMessage({ ok: true, results });
}

run().catch((err) => {
  parentPort.postMessage({ ok: false, error: err?.message || String(err) });
});
