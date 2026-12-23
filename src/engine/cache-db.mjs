/**
 * Normalized SQLite WAL cache (`${dataDir}/index.sqlite`).
 * Replaces the old 8.67 MB JSON full-rewrite cache with fast transactional upserts,
 * O(changed) disk writes, and automatic self-healing on schema salt mismatch or corruption.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ENGINE_VERSION,
  TA_CACHE_SCHEMA_REV,
  TA_ENUM_ID_INFO,
  TA_MEM_FILE_RE,
  TA_SLUG_LABELS
} from '../shared/pricing.mjs';

export const TA_CACHE_SALT = crypto
  .createHash('sha1')
  .update(
    JSON.stringify({
      v: ENGINE_VERSION,
      rev: TA_CACHE_SCHEMA_REV,
      slugs: TA_SLUG_LABELS,
      enums: TA_ENUM_ID_INFO,
      memRe: TA_MEM_FILE_RE.source
    })
  )
  .digest('hex')
  .slice(0, 16);

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS cache_meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS db_files (
  db_path TEXT PRIMARY KEY,
  store TEXT NOT NULL,
  db_id TEXT NOT NULL,
  sig TEXT NOT NULL,
  mtime_ms REAL NOT NULL,
  mtime_sec INTEGER NOT NULL,
  last_ts INTEGER NOT NULL,
  call_count INTEGER NOT NULL,
  is_side_question INTEGER NOT NULL,
  traj_meta_json TEXT NOT NULL,
  req_ids_z BLOB
);
CREATE TABLE IF NOT EXISTS db_facts (
  db_path TEXT NOT NULL,
  date TEXT NOT NULL,
  model TEXT NOT NULL,
  pool TEXT NOT NULL,
  scenario TEXT NOT NULL,
  subagent_type TEXT NOT NULL,
  calls INTEGER NOT NULL,
  in_tok INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  out_tok INTEGER NOT NULL,
  think_tok INTEGER NOT NULL,
  resp_tok INTEGER NOT NULL,
  total INTEGER NOT NULL,
  weighted INTEGER NOT NULL,
  billable INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_db_facts_path ON db_facts(db_path);
CREATE TABLE IF NOT EXISTS db_hours (
  db_path TEXT NOT NULL,
  date TEXT NOT NULL,
  hour INTEGER NOT NULL,
  calls INTEGER NOT NULL,
  weighted INTEGER NOT NULL,
  total INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_db_hours_path ON db_hours(db_path);
CREATE TABLE IF NOT EXISTS db_side_calls (
  db_path TEXT PRIMARY KEY,
  calls_json TEXT NOT NULL
);
`;

function removeDbFiles(dbFile) {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(`${dbFile}${suffix}`);
    } catch {}
  }
}

export function openCacheDb(DatabaseSync, dataDir) {
  const dbFile = path.join(dataDir, 'index.sqlite');
  fs.mkdirSync(dataDir, { recursive: true });

  let db = null;
  let stmts = null;

  function initConnection() {
    if (db) {
      try {
        db.close();
      } catch {}
      db = null;
    }
    db = new DatabaseSync(dbFile);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000;');
    db.exec(SCHEMA_SQL);

    const metaRow = db.prepare('SELECT v FROM cache_meta WHERE k = ?').get('salt');
    if (metaRow?.v !== TA_CACHE_SALT) {
      db.exec('BEGIN; DELETE FROM db_facts; DELETE FROM db_hours; DELETE FROM db_side_calls; DELETE FROM db_files; DELETE FROM cache_meta; COMMIT;');
      db.prepare('INSERT OR REPLACE INTO cache_meta (k, v) VALUES (?, ?)').run('salt', TA_CACHE_SALT);
    }

    stmts = {
      delFacts: db.prepare('DELETE FROM db_facts WHERE db_path = ?'),
      delHours: db.prepare('DELETE FROM db_hours WHERE db_path = ?'),
      delSide: db.prepare('DELETE FROM db_side_calls WHERE db_path = ?'),
      delFile: db.prepare('DELETE FROM db_files WHERE db_path = ?'),
      upsertFile: db.prepare(`
        INSERT OR REPLACE INTO db_files (
          db_path, store, db_id, sig, mtime_ms, mtime_sec, last_ts, call_count, is_side_question, traj_meta_json, req_ids_z
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      insFact: db.prepare(`
        INSERT INTO db_facts (
          db_path, date, model, pool, scenario, subagent_type,
          calls, in_tok, cache_read, out_tok, think_tok, resp_tok, total, weighted, billable
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      insHour: db.prepare(`
        INSERT INTO db_hours (db_path, date, hour, calls, weighted, total) VALUES (?, ?, ?, ?, ?, ?)
      `),
      upsertSide: db.prepare('INSERT OR REPLACE INTO db_side_calls (db_path, calls_json) VALUES (?, ?)')
    };
  }

  function ensureReady() {
    if (db && stmts) return;
    try {
      initConnection();
    } catch {
      removeDbFiles(dbFile);
      initConnection();
    }
  }

  function healAndRetry(fn) {
    try {
      ensureReady();
      return fn();
    } catch (err) {
      const msg = String(err?.message || '');
      if (/corrupt|not a database|malformed|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(msg)) {
        try {
          db?.close();
        } catch {}
        db = null;
        stmts = null;
        removeDbFiles(dbFile);
        initConnection();
        return fn();
      }
      throw err;
    }
  }

  return {
    dbFile,

    loadAll() {
      return healAndRetry(() => {
        const entries = new Map();
        const fileRows = db.prepare('SELECT * FROM db_files').all();
        for (const r of fileRows) {
          let trajMeta = {};
          try {
            trajMeta = JSON.parse(r.traj_meta_json || '{}');
          } catch {}
          entries.set(r.db_path, {
            dbPath: r.db_path,
            store: r.store,
            sig: r.sig,
            mtimeMs: Number(r.mtime_ms) || 0,
            compact: {
              ok: true,
              dbId: r.db_id,
              mtimeSec: Number(r.mtime_sec) || 0,
              lastTs: Number(r.last_ts) || 0,
              callCount: Number(r.call_count) || 0,
              isSideQuestion: Boolean(r.is_side_question),
              trajMeta,
              reqIdsZ: r.req_ids_z ? Buffer.from(r.req_ids_z) : null,
              facts: [],
              hours: [],
              sideCalls: null
            }
          });
        }

        const factRows = db.prepare('SELECT * FROM db_facts').all();
        for (const r of factRows) {
          const entry = entries.get(r.db_path);
          if (!entry) continue;
          entry.compact.facts.push({
            date: r.date,
            model: r.model,
            pool: r.pool,
            scenario: r.scenario,
            subagentType: r.subagent_type,
            calls: r.calls,
            inTok: r.in_tok,
            cacheRead: r.cache_read,
            outTok: r.out_tok,
            thinkTok: r.think_tok,
            respTok: r.resp_tok,
            total: r.total,
            weighted: r.weighted,
            billable: r.billable
          });
        }

        const hourRows = db.prepare('SELECT * FROM db_hours').all();
        for (const r of hourRows) {
          const entry = entries.get(r.db_path);
          if (!entry) continue;
          entry.compact.hours.push({
            date: r.date,
            hour: r.hour,
            calls: r.calls,
            weighted: r.weighted,
            total: r.total
          });
        }

        const sideRows = db.prepare('SELECT db_path, calls_json FROM db_side_calls').all();
        for (const r of sideRows) {
          const entry = entries.get(r.db_path);
          if (!entry) continue;
          try {
            entry.compact.sideCalls = JSON.parse(r.calls_json || '[]');
          } catch {
            entry.compact.sideCalls = [];
          }
        }
        return entries;
      });
    },

    upsertBatch(items) {
      if (!items || items.length === 0) return;
      healAndRetry(() => {
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const item of items) {
            const { dbPath, store, sig, mtimeMs, compact } = item;
            stmts.delFacts.run(dbPath);
            stmts.delHours.run(dbPath);
            stmts.delSide.run(dbPath);
            stmts.upsertFile.run(
              dbPath,
              store,
              compact.dbId,
              sig,
              mtimeMs || 0,
              compact.mtimeSec || 0,
              compact.lastTs || 0,
              compact.callCount || 0,
              compact.isSideQuestion ? 1 : 0,
              JSON.stringify(compact.trajMeta || {}),
              compact.reqIdsZ || null
            );
            if (compact.isSideQuestion) {
              stmts.upsertSide.run(dbPath, JSON.stringify(compact.sideCalls || []));
            } else {
              for (const f of compact.facts || []) {
                stmts.insFact.run(
                  dbPath,
                  f.date,
                  f.model,
                  f.pool,
                  f.scenario,
                  f.subagentType || '',
                  f.calls,
                  f.inTok,
                  f.cacheRead,
                  f.outTok,
                  f.thinkTok,
                  f.respTok,
                  f.total,
                  f.weighted,
                  f.billable
                );
              }
              for (const h of compact.hours || []) {
                stmts.insHour.run(dbPath, h.date, h.hour, h.calls, h.weighted, h.total);
              }
            }
          }
          db.exec('COMMIT');
        } catch (err) {
          try {
            db.exec('ROLLBACK');
          } catch {}
          throw err;
        }
      });
    },

    deletePaths(paths) {
      if (!paths || paths.length === 0) return;
      healAndRetry(() => {
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const p of paths) {
            stmts.delFacts.run(p);
            stmts.delHours.run(p);
            stmts.delSide.run(p);
            stmts.delFile.run(p);
          }
          db.exec('COMMIT');
        } catch (err) {
          try {
            db.exec('ROLLBACK');
          } catch {}
          throw err;
        }
      });
    },

    clearAll() {
      healAndRetry(() => {
        db.exec('BEGIN IMMEDIATE; DELETE FROM db_facts; DELETE FROM db_hours; DELETE FROM db_side_calls; DELETE FROM db_files; COMMIT;');
      });
    },

    close() {
      if (db) {
        try {
          db.close();
        } catch {}
        db = null;
        stmts = null;
      }
    }
  };
}
