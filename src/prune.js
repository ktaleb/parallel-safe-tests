// `pst prune`: drop databases whose worktree is gone, and templates nothing
// uses. Only registry-owned databases whose comment still matches their row
// are candidates, and one whose worktree lock is held is never dropped. Dry
// run unless --apply.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { ddl } from './ddl.js';
import { normalizePath, realPath } from './identity.js';
import { lockKey, NS } from './locks.js';
import { REGISTRY_DB } from './names.js';
import { connect, appName } from './pg.js';
import {
  allDatabaseRows, allTemplateRows, deleteDatabaseRow, deleteTemplateRow, serverDatabases,
} from './registry.js';

const RECENT_TEMPLATE_MS = 10 * 60_000; // a template touched this recently may be about to be cloned

/** Why a worktree path no longer counts as live, or null if it does. */
export function whyGone(worktreePath) {
  if (!fs.existsSync(worktreePath)) return 'its folder is gone';
  let listing;
  try {
    listing = execFileSync('git', ['-C', worktreePath, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return 'its folder is no longer a git checkout';
  }
  const live = listing.split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => {
    const p = l.slice('worktree '.length).trim();
    try { return normalizePath(realPath(p)); } catch { return normalizePath(p); }
  });
  return live.includes(worktreePath) ? null : 'it is not in `git worktree list`';
}

async function lockFree(c, kind, name) {
  const k = lockKey(kind, name);
  const got = (await c.query('SELECT pg_try_advisory_lock($1::int, $2::int) AS g', [NS, k])).rows[0].g;
  return got ? k : null;
}

/**
 * Plan (and with apply, carry out) the prune.
 * Returns { drops: [{db, why, done, skipped?}], staleRows: [...] }.
 */
export async function prune(baseUrl, { apply = false, olderThanDays = null, now = Date.now() } = {}) {
  const c = await connect(baseUrl, { db: REGISTRY_DB, application_name: appName(' prune') });
  const out = { drops: [], staleRows: [] };
  try {
    const server = new Map((await serverDatabases(c)).map((d) => [d.name, d]));
    const rows = await allDatabaseRows(c);
    const byWorktree = new Map();
    for (const r of rows) {
      if (!byWorktree.has(r.worktree_name)) byWorktree.set(r.worktree_name, []);
      byWorktree.get(r.worktree_name).push(r);
    }
    const dropped = new Set();
    for (const [wtName, group] of byWorktree) {
      const path = group[0].worktree_path;
      let why = whyGone(path);
      const lastUsed = Math.max(...group.map((r) => new Date(r.last_used_at).getTime()));
      if (!why && olderThanDays != null && now - lastUsed > olderThanDays * 86_400_000) {
        why = `unused for ${Math.floor((now - lastUsed) / 86_400_000)} days`;
      }
      if (!why) continue;
      // Take the worktree's lock for the whole group: a running run is never pruned.
      const held = apply ? await lockFree(c, 'db', wtName) : 0;
      for (const r of group) {
        const s = server.get(r.db_name);
        if (!s) { out.staleRows.push(r.db_name); if (apply) await deleteDatabaseRow(c, r.db_name); continue; }
        const matches = s.comment && s.comment.kind === r.kind && s.comment.path === r.worktree_path;
        const entry = { db: r.db_name, why: `worktree ${path}: ${why}` };
        if (!matches) { entry.skipped = 'its comment does not match the registry; left alone'; out.drops.push(entry); continue; }
        if (apply && held === null) { entry.skipped = 'a run holds it right now'; out.drops.push(entry); continue; }
        if (apply) { await ddl(c, 'dropDatabase', { name: r.db_name }); await deleteDatabaseRow(c, r.db_name); entry.done = true; }
        dropped.add(r.db_name);
        out.drops.push(entry);
      }
      if (apply && held !== null) await c.query('SELECT pg_advisory_unlock($1::int, $2::int)', [NS, held]);
    }
    const usedKeys = new Set(rows.filter((r) => !dropped.has(r.db_name)).map((r) => r.template_key));
    for (const t of await allTemplateRows(c)) {
      if (usedKeys.has(t.key)) continue;
      if (now - new Date(t.last_used_at).getTime() < RECENT_TEMPLATE_MS) continue;
      const s = server.get(t.db_name);
      if (!s) { out.staleRows.push(t.db_name); if (apply) await deleteTemplateRow(c, t.key); continue; }
      const entry = { db: t.db_name, why: 'template no worktree uses' };
      if (!(s.comment?.kind === 'template' && s.comment.key === t.key)) { entry.skipped = 'its comment does not match the registry; left alone'; out.drops.push(entry); continue; }
      if (apply) {
        const held = await lockFree(c, 'tpl', t.key);
        if (held === null) { entry.skipped = 'it is being built right now'; out.drops.push(entry); continue; }
        await ddl(c, 'unmarkTemplate', { name: t.db_name });
        await ddl(c, 'dropDatabase', { name: t.db_name });
        await deleteTemplateRow(c, t.key);
        await c.query('SELECT pg_advisory_unlock($1::int, $2::int)', [NS, held]);
        entry.done = true;
      }
      out.drops.push(entry);
    }
    return out;
  } finally {
    await c.end().catch(() => {});
  }
}
