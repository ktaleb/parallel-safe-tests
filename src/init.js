// `npx parallel-safe-tests init`: detect the runner and the migration tool,
// show the config it would write and the one-line change to the test script,
// and write only pst.config.json, only after a yes. It never edits
// package.json or any other file.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { CONFIG_FILE, readEnvFiles } from './config.js';
import { hostsOf } from './pg.js';

const ENV_FILES = ['.env', '.env.local', '.env.test', '.env.test.local'];

export function detect(root) {
  const pkg = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { return {}; } })();
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const has = (f) => fs.existsSync(path.join(root, f));
  const runner = deps.vitest ? 'vitest' : deps.jest ? 'jest' : null;
  let migrator = null;
  if (has('prisma/schema.prisma') || deps.prisma) migrator = 'prisma';
  else if (['drizzle.config.ts', 'drizzle.config.js', 'drizzle.config.mjs', 'drizzle.config.json'].some(has)) migrator = 'drizzle';
  else if (['knexfile.js', 'knexfile.ts', 'knexfile.cjs', 'knexfile.mjs'].some(has)) migrator = 'knex';
  const files = ENV_FILES.filter(has);
  const vars = readEnvFiles(root, files);
  return { pkg, runner, migrator, envFiles: files, vars };
}

export function proposal(root) {
  const d = detect(root);
  const pgVar = ['DIRECT_URL', 'DATABASE_URL', 'POSTGRES_URL'].find((k) => /^postgres(ql)?:/.test(d.vars[k] ?? ''));
  const redisVar = ['REDIS_URL'].find((k) => /^rediss?:/.test(d.vars[k] ?? ''));
  const cfg = {
    postgres: {
      url: pgVar ? `\${${pgVar}}` : 'postgresql://postgres@localhost:5432/postgres',
      ...(d.migrator ? { preset: d.migrator } : { migrate: 'npm run migrate', migrations: ['migrations/**'] }),
    },
    redis: redisVar ? { url: `\${${redisVar}}` } : false,
    env: {},
  };
  const envVars = new Set(['DATABASE_URL']);
  if (pgVar) envVars.add(pgVar);
  for (const k of envVars) cfg.env[k] = '{pg.url}';
  if (redisVar) cfg.env[redisVar] = '{redis.url}';
  if (d.envFiles.length && (pgVar || redisVar)) cfg.envFiles = d.envFiles;
  const hosts = new Set();
  for (const v of [pgVar && d.vars[pgVar], redisVar && d.vars[redisVar]].filter(Boolean)) {
    try { for (const h of hostsOf(v)) hosts.add(h); } catch {}
  }
  const extra = [...hosts].filter((h) => !['localhost', '127.0.0.1', '::1'].includes(h) && !h.startsWith('/'));
  if (extra.length) cfg.allowHosts = ['localhost', '127.0.0.1', '::1', ...extra];
  const testScript = d.pkg.scripts?.test;
  const notes = [];
  if (!d.migrator) notes.push('no Prisma, Drizzle or Knex found: set postgres.migrate and postgres.migrations by hand');
  if (!pgVar) notes.push('no Postgres URL found in .env files: set postgres.url (a direct URL to a role with CREATEDB)');
  if (extra.length) notes.push(`${extra.join(', ')} is not loopback; it was added to allowHosts because your env files use it. Remove it if that server is not disposable.`);
  return { detected: d, cfg, testScript, notes };
}

export async function init(root, { yes = false, out = process.stdout, input = process.stdin } = {}) {
  const p = proposal(root);
  const file = path.join(root, CONFIG_FILE);
  const text = `${JSON.stringify(p.cfg, null, 2)}\n`;
  out.write(`Detected: runner ${p.detected.runner ?? 'none'}, migrations ${p.detected.migrator ?? 'none'}, env files ${p.detected.envFiles.join(', ') || 'none'}\n\n`);
  out.write(`${fs.existsSync(file) ? 'Would REPLACE' : 'Would write'} ${CONFIG_FILE}:\n\n${text}\n`);
  for (const n of p.notes) out.write(`note: ${n}\n`);
  out.write('\nThen change your test script (pst does not edit package.json):\n');
  if (p.testScript) out.write(`  - "test": ${JSON.stringify(p.testScript)}\n  + "test": ${JSON.stringify(`pst exec -- ${p.testScript}`)}\n`);
  else out.write('  "test": "pst exec -- <your test command>"\n');
  if (!yes) {
    if (!input.isTTY) { out.write(`\nNothing written. Run again with --yes to write ${CONFIG_FILE}.\n`); return { written: false, ...p }; }
    const rl = readline.createInterface({ input, output: out });
    const a = (await rl.question(`\nWrite ${CONFIG_FILE}? [y/N] `)).trim().toLowerCase();
    rl.close();
    if (a !== 'y' && a !== 'yes') { out.write('Nothing written.\n'); return { written: false, ...p }; }
  }
  fs.writeFileSync(file, text);
  out.write(`Wrote ${CONFIG_FILE}.\n`);
  return { written: true, ...p };
}
