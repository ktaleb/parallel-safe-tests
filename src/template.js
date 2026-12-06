// Templates: one database per distinct schema, built once by the project's own
// migrate command, then cloned for every worktree. A template is built under a
// temporary name and renamed into place only after the migrate command
// succeeds, then closed to connections, so a clone never fails (or ends
// anyone's session) because something is connected to it.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ddl } from './ddl.js';
import { expandGlobs, renderTemplate } from './config.js';
import { acquire } from './locks.js';
import { buildName, buildPrefix, sha256, templateName } from './names.js';
import { withDb } from './pg.js';
import { commentFor, getTemplateRow, serverDatabases, touchTemplate, upsertTemplateRow } from './registry.js';
import { PstError, log, redact } from './redact.js';

const PST_MAJOR = Number(createRequire(import.meta.url)('../package.json').version.split('.')[0]);

/**
 * The template key: the migration files (paths and contents), the migrate
 * command, the server's major version, and pst's major version.
 */
export function templateKey({ root, migrations, migrate, serverMajor, pstMajor = PST_MAJOR }) {
  const files = expandGlobs(root, migrations);
  const h = [`pst-template pst-major:${pstMajor}`, `server-major:${serverMajor}`, `migrate:${migrate}`];
  // Line endings are not schema: a checkout with core.autocrlf has CRLF where
  // another has LF, and both must share one template.
  for (const f of files) h.push(`file:${f}:${sha256(contentForKey(fs.readFileSync(path.join(root, f))))}`);
  return { key: sha256(h.join('\n')), files };
}

/** File bytes as hashed: CRLF folded to LF unless the file is binary (has a NUL). */
export function contentForKey(buf) {
  return buf.includes(0) ? buf : Buffer.from(buf.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
}

/** Run the migrate command against `db`. Resolves { code, output }. */
function runMigrate(cmd, { cwd, env }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, { cwd, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const chunks = [];
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => chunks.push(d));
    child.on('error', (err) => resolve({ code: -1, output: String(err.message) }));
    child.on('close', (code, signal) => resolve({ code: code ?? (signal ? 128 : -1), output: Buffer.concat(chunks).toString('utf8') }));
  });
}

async function sessionsOn(c, db) {
  return (await c.query(
    `SELECT pid, application_name, client_addr::text AS addr FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
    [db],
  )).rows;
}

const describeSessions = (rows) => rows.map((r) => `pid ${r.pid} "${r.application_name}"${r.addr ? ` from ${r.addr}` : ''}`).join(', ');

/** Make sure the template for `key` exists. Builds it under its own lock if not. */
export async function ensureTemplate(ctx) {
  const { baseUrl, key, cfg, root, timeoutSec, buildEnv } = ctx;
  const name = templateName(key);
  const lock = await acquire(baseUrl, { kind: 'tpl', name: key, what: `the template build lock (${name})`, timeoutSec });
  const c = lock.client;
  try {
    const onServer = (await serverDatabases(c)).filter((d) => d.name === name || d.name.startsWith(buildPrefix(key)));
    const tpl = onServer.find((d) => d.name === name);
    if (tpl) {
      if (tpl.comment?.kind !== 'template' || tpl.comment.key !== key) {
        throw new PstError(`a database named ${name} exists that pst did not build; pst will not use or drop it`, { code: 'FOREIGN_DB', hint: `drop it yourself if it is not needed: DROP DATABASE "${name}"` });
      }
      await upsertTemplateRow(c, key, name); // adopts a template whose build crashed after the rename
      await touchTemplate(c, key);
      return name;
    }
    // Under this lock, any build database for this key is a crashed build.
    for (const d of onServer) {
      if (d.comment?.kind === 'build' && d.comment.key === key) {
        if (d.isTemplate) await ddl(c, 'unmarkTemplate', { name: d.name });
        await ddl(c, 'dropDatabase', { name: d.name });
      }
    }
    const build = buildName(key);
    const started = Date.now();
    log(`building template ${name} with \`${cfg.postgres.migrate}\` (first run, or the migrations changed)…`);
    await ddl(c, 'createDatabase', { name: build, from: cfg.postgres.templateBase });
    await ddl(c, 'commentDatabase', { name: build, text: commentFor('build', key, '') });
    let ok = false;
    try {
      const { code, output } = await runMigrate(cfg.postgres.migrate, { cwd: root, env: { ...process.env, ...buildEnv(build) } });
      if (code !== 0) {
        const tail = output.trim().split(/\r?\n/).slice(-40).join('\n');
        throw new PstError(`the migrate command failed (exit ${code}); nothing was kept.\n--- ${cfg.postgres.migrate} ---\n${redact(tail)}`, { code: 'MIGRATE_FAILED' });
      }
      // The migrate command's connections must be gone before the rename.
      let left = await sessionsOn(c, build);
      for (let i = 0; left.length && i < 20; i++) { await new Promise((r) => setTimeout(r, 500)); left = await sessionsOn(c, build); }
      if (left.length) {
        throw new PstError(`the migrate command left sessions open on ${build} after it exited: ${describeSessions(left)}`, { code: 'MIGRATE_LINGERS' });
      }
      await ddl(c, 'commentDatabase', { name: build, text: commentFor('template', key, '') });
      await ddl(c, 'renameDatabase', { from: build, to: name });
      await ddl(c, 'markTemplate', { name });
      await upsertTemplateRow(c, key, name);
      ok = true;
      log(`template ${name} built in ${((Date.now() - started) / 1000).toFixed(1)} s`);
      return name;
    } finally {
      if (!ok) {
        // Nothing half-made is left: the build database goes, whichever name it has now.
        for (const n of [build, name]) {
          const d = (await serverDatabases(c)).find((x) => x.name === n);
          if (d && (d.comment?.kind === 'build' || d.comment?.kind === 'template') && d.comment.key === key) {
            if (d.isTemplate) await ddl(c, 'unmarkTemplate', { name: n });
            await ddl(c, 'dropDatabase', { name: n });
          }
        }
      }
    }
  } finally {
    await lock.release();
  }
}

/** The env the migrate command gets: every configured variable, pointed at the build database. */
export function makeBuildEnv(cfg) {
  return (db) => {
    const out = {};
    const extras = Object.fromEntries(Object.keys(cfg.postgres.extras).map((e) => [e, db]));
    for (const [k, t] of Object.entries(cfg.env)) {
      out[k] = renderTemplate(t, { pgUrl: (d) => withDb(cfg.postgres.url, d), db, extras, redisUrl: cfg.redis?.url ?? '', redisDb: '' });
    }
    return out;
  };
}
