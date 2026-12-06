// The registry: one database inside the managed prefix (never the server's
// maintenance database), recording every database pst made, every template,
// and who holds what. Every managed database ALSO carries a comment naming
// pst, its template key and its worktree; prune needs both, so a database that
// only looks managed is never dropped.

import { ddl } from './ddl.js';
import { connect, withClient } from './pg.js';
import { REGISTRY_DB } from './names.js';
import { acquire } from './locks.js';
import { PstError } from './redact.js';

export const SCHEMA_VERSION = 1;

const TABLES = {
  pst_meta: 'id int PRIMARY KEY DEFAULT 1 CHECK (id = 1), schema_version int NOT NULL',
  pst_databases:
    'db_name text PRIMARY KEY, worktree_name text NOT NULL, kind text NOT NULL, worktree_path text NOT NULL, ' +
    'template_key text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz NOT NULL DEFAULT now()',
  pst_templates: 'key text PRIMARY KEY, db_name text NOT NULL UNIQUE, built_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz NOT NULL DEFAULT now()',
  pst_holders: 'lock_name text PRIMARY KEY, pid int NOT NULL, host text NOT NULL, command text NOT NULL, started_at timestamptz NOT NULL, child_pid int',
};

/** Upgrades from version N to N+1, run in order. Empty while there is one version. */
const UPGRADES = {};

const IGNORABLE_CREATE = new Set(['42P04', '23505']); // exists; or two CREATEs raced on the catalog index

/** Make sure the registry database exists and its schema is current. */
export async function ensureRegistry(baseUrl, { timeoutSec }) {
  await withClient(baseUrl, {}, async (c) => {
    const exists = (await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [REGISTRY_DB])).rowCount > 0;
    if (exists) return;
    try {
      // template0 accepts no connections, so this never fails because
      // someone is connected to the source.
      await ddl(c, 'createDatabase', { name: REGISTRY_DB, from: 'template0' });
    } catch (err) {
      if (!IGNORABLE_CREATE.has(err.code)) {
        if (err.code === '42501') throw new PstError(`the role in postgres.url cannot create databases`, { code: 'NO_CREATEDB', hint: 'grant it: ALTER ROLE <role> CREATEDB' });
        throw err;
      }
    }
  });
  const lock = await acquire(baseUrl, { kind: 'registry', name: 'schema', what: 'the registry schema lock', timeoutSec: Math.max(timeoutSec, 30) });
  try {
    const c = lock.client;
    for (const [name, columns] of Object.entries(TABLES)) await ddl(c, 'createTable', { name, columns });
    await c.query('INSERT INTO pst_meta (id, schema_version) VALUES (1, $1) ON CONFLICT (id) DO NOTHING', [SCHEMA_VERSION]);
    let v = (await c.query('SELECT schema_version FROM pst_meta')).rows[0].schema_version;
    if (v > SCHEMA_VERSION) {
      throw new PstError(`the registry is at schema ${v}, newer than this pst understands (${SCHEMA_VERSION})`, { code: 'REGISTRY_NEWER', hint: 'upgrade parallel-safe-tests in this checkout' });
    }
    while (v < SCHEMA_VERSION) {
      await UPGRADES[v](c);
      v += 1;
      await c.query('UPDATE pst_meta SET schema_version = $1', [v]);
    }
  } finally {
    await lock.release();
  }
}

/** A plain connection to the registry, for reads and bookkeeping. */
export function openRegistry(baseUrl, opts = {}) {
  return connect(baseUrl, { db: REGISTRY_DB, ...opts });
}

// ---- the comment every managed database carries --------------------------

export function commentFor(kind, key, path) {
  return `pst:1 ${JSON.stringify({ kind, key, path })}`;
}

export function parseComment(text) {
  if (typeof text !== 'string' || !text.startsWith('pst:1 ')) return null;
  try { return JSON.parse(text.slice(6)); } catch { return null; }
}

/** Every database on the server with the prefix: name, comment, template flag. */
export async function serverDatabases(c) {
  const r = await c.query(
    `SELECT datname, datistemplate, shobj_description(oid, 'pg_database') AS comment
       FROM pg_database WHERE datname LIKE 'pst\\_%' ORDER BY datname`,
  );
  return r.rows.map((x) => ({ name: x.datname, isTemplate: x.datistemplate, comment: parseComment(x.comment) }));
}

// ---- rows ----------------------------------------------------------------

export async function getDatabaseRows(c, worktreeName) {
  return (await c.query('SELECT * FROM pst_databases WHERE worktree_name = $1 ORDER BY db_name', [worktreeName])).rows;
}

export async function allDatabaseRows(c) {
  return (await c.query('SELECT * FROM pst_databases ORDER BY worktree_path, db_name')).rows;
}

export async function upsertDatabaseRow(c, row) {
  await c.query(
    `INSERT INTO pst_databases (db_name, worktree_name, kind, worktree_path, template_key)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (db_name) DO UPDATE SET worktree_name = $2, kind = $3, worktree_path = $4, template_key = $5,
       created_at = now(), last_used_at = now()`,
    [row.db_name, row.worktree_name, row.kind, row.worktree_path, row.template_key],
  );
}

export async function touchDatabases(c, worktreeName) {
  await c.query('UPDATE pst_databases SET last_used_at = now() WHERE worktree_name = $1', [worktreeName]);
}

export async function deleteDatabaseRow(c, dbName) {
  await c.query('DELETE FROM pst_databases WHERE db_name = $1', [dbName]);
}

export async function getTemplateRow(c, key) {
  return (await c.query('SELECT * FROM pst_templates WHERE key = $1', [key])).rows[0] ?? null;
}

export async function allTemplateRows(c) {
  return (await c.query('SELECT * FROM pst_templates ORDER BY built_at')).rows;
}

export async function upsertTemplateRow(c, key, dbName) {
  await c.query(
    `INSERT INTO pst_templates (key, db_name) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET db_name = $2, last_used_at = now()`,
    [key, dbName],
  );
}

export async function touchTemplate(c, key) {
  await c.query('UPDATE pst_templates SET last_used_at = now() WHERE key = $1', [key]);
}

export async function deleteTemplateRow(c, key) {
  await c.query('DELETE FROM pst_templates WHERE key = $1', [key]);
}

export async function setHolder(c, lockName, h) {
  await c.query(
    `INSERT INTO pst_holders (lock_name, pid, host, command, started_at, child_pid) VALUES ($1, $2, $3, $4, now(), $5)
     ON CONFLICT (lock_name) DO UPDATE SET pid = $2, host = $3, command = $4, started_at = now(), child_pid = $5`,
    [lockName, h.pid, h.host, h.command.slice(0, 300), h.childPid ?? null],
  );
}

export async function setHolderChild(c, lockName, pid, childPid) {
  await c.query('UPDATE pst_holders SET child_pid = $3 WHERE lock_name = $1 AND pid = $2', [lockName, pid, childPid]);
}

export async function getHolder(c, lockName) {
  return (await c.query('SELECT * FROM pst_holders WHERE lock_name = $1', [lockName])).rows[0] ?? null;
}

export async function clearHolder(c, lockName, pid) {
  await c.query('DELETE FROM pst_holders WHERE lock_name = $1 AND pid = $2', [lockName, pid]);
}

export async function allHolders(c) {
  return (await c.query('SELECT * FROM pst_holders ORDER BY started_at')).rows;
}
