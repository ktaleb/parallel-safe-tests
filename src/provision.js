// A worktree's databases: its main one, its named extras, and (optionally) one
// per test worker. Each is cloned from the template whose key it records. When
// the checkout's key differs, the database is dropped and cloned again, never
// migrated forward or back. A database pst did not create is never adopted.
// Called only while this worktree's lock is held.

import { ddl } from './ddl.js';
import { extraDbName, workerDbName } from './names.js';
import {
  commentFor, deleteDatabaseRow, getDatabaseRows, serverDatabases, touchDatabases, upsertDatabaseRow,
} from './registry.js';
import { PstError, log } from './redact.js';

/** The databases this worktree needs, as { db, kind, source }. */
export function wantedDatabases(name, cfg) {
  const out = [{ db: name, kind: 'main', source: 'template' }];
  for (const [e, source] of Object.entries(cfg.postgres.extras)) out.push({ db: extraDbName(name, e), kind: `extra:${e}`, source });
  for (let n = 1; n <= cfg.postgres.perWorker; n++) out.push({ db: workerDbName(name, n), kind: `worker:${n}`, source: 'template' });
  return out;
}

const isOurs = (row, onServer) =>
  Boolean(row && onServer?.comment && onServer.comment.kind === row.kind && onServer.comment.path === row.worktree_path);

/**
 * Make every wanted database exist at the current key. Returns
 * { created: [...], reused: [...], dropped: [...] }.
 */
export async function ensureWorktreeDatabases(c, { identity, key, template, cfg, serverMajor }) {
  const wanted = wantedDatabases(identity.name, cfg);
  const rows = await getDatabaseRows(c, identity.name);
  const server = new Map((await serverDatabases(c)).map((d) => [d.name, d]));
  const result = { created: [], reused: [], dropped: [] };

  // Databases this worktree no longer needs (fewer workers, a removed extra).
  for (const row of rows) {
    if (wanted.some((w) => w.db === row.db_name)) continue;
    const s = server.get(row.db_name);
    if (s && isOurs(row, s)) { await ddl(c, 'dropDatabase', { name: row.db_name }); result.dropped.push(row.db_name); }
    await deleteDatabaseRow(c, row.db_name);
  }

  for (const w of wanted) {
    const wantKey = w.source === 'template' ? key : 'empty';
    const row = rows.find((r) => r.db_name === w.db);
    const s = server.get(w.db);
    if (row && s && isOurs(row, s) && row.template_key === wantKey && s.comment.key === wantKey && row.worktree_path === identity.path) {
      result.reused.push(w.db);
      continue;
    }
    if (s) {
      if (!isOurs(row, s)) {
        throw new PstError(
          `a database named ${w.db} exists that pst did not create for this worktree; pst will not use or drop it`,
          { code: 'FOREIGN_DB', hint: `drop it yourself if it is not needed (DROP DATABASE "${w.db}"), or pick another name with PST_NAME` },
        );
      }
      if (row.template_key !== wantKey) log(`schema changed: cloning ${w.db} again from ${template}`);
      await ddl(c, 'dropDatabase', { name: w.db });
    }
    try {
      await ddl(c, 'createDatabase', {
        name: w.db,
        from: w.source === 'template' ? template : cfg.postgres.templateBase,
        strategy: serverMajor >= 15 ? cfg.postgres.cloneStrategy : undefined,
      });
    } catch (err) {
      if (err.code === '55006') {
        const who = (await c.query(`SELECT pid, application_name FROM pg_stat_activity WHERE datname = $1`, [w.source === 'template' ? template : cfg.postgres.templateBase])).rows
          .map((r) => `pid ${r.pid} "${r.application_name}"`).join(', ');
        throw new PstError(`cannot clone ${w.db}: something is connected to its source: ${who || 'unknown'}`, { code: 'TEMPLATE_IN_USE', hint: 'end those sessions; pst never ends them for you' });
      }
      throw err;
    }
    await ddl(c, 'commentDatabase', { name: w.db, text: commentFor(w.kind, wantKey, identity.path) });
    await upsertDatabaseRow(c, { db_name: w.db, worktree_name: identity.name, kind: w.kind, worktree_path: identity.path, template_key: wantKey });
    result.created.push(w.db);
  }
  await touchDatabases(c, identity.name);
  return result;
}
