#!/usr/bin/env node
// pst: run a test command against databases of this checkout's own.

import { readFileSync } from 'node:fs';
import { exec, prepare } from '../src/exec.js';
import { status, doctor } from '../src/status.js';
import { prune } from '../src/prune.js';
import { init } from '../src/init.js';
import { gitToplevel } from '../src/identity.js';
import { assertSafeTarget } from '../src/pg.js';
import { PstError, redact } from '../src/redact.js';

const USAGE = `pst: run your tests with a database of this worktree's own

  pst exec -- <command>      run <command> with this worktree's databases
                             e.g.  pst exec -- npm test
  pst status [--all]         this worktree's database, and who is using it
  pst doctor                 check the setup and say what to fix
  pst prune [--apply]        drop databases of deleted worktrees (lists first)
            [--older-than <days>]
  pst init [--yes]           write pst.config.json for this project (shows it first)
  pst --version

Guide: https://github.com/ktaleb/parallel-safe-tests/blob/main/docs/guide.md`;

async function main(args) {
  const [cmd, ...rest] = args;
  const flag = (f) => rest.includes(f);
  switch (cmd) {
    case 'exec': {
      const i = rest.indexOf('--');
      return exec(i === -1 ? rest : rest.slice(i + 1));
    }
    case 'status': {
      process.stdout.write(`${await status(prepare({ cwd: process.cwd(), env: process.env }), { all: flag('--all') })}\n`);
      return 0;
    }
    case 'doctor': {
      const checks = await doctor(prepare({ cwd: process.cwd(), env: process.env }));
      const mark = { ok: '✓', warn: '!', fail: '✗' };
      for (const c of checks) {
        process.stdout.write(`${mark[c.level]} ${c.id.padEnd(16)} ${c.text}\n`);
        if (c.fix && c.level !== 'ok') process.stdout.write(`  ${' '.repeat(16)} → ${c.fix}\n`);
      }
      return checks.some((c) => c.level === 'fail') ? 1 : 0;
    }
    case 'prune': {
      const { cfg } = prepare({ cwd: process.cwd(), env: process.env });
      assertSafeTarget(cfg.postgres.url, cfg);
      const i = rest.indexOf('--older-than');
      let olderThanDays = null;
      if (i !== -1) {
        olderThanDays = Number(rest[i + 1]);
        if (!Number.isFinite(olderThanDays) || olderThanDays < 0) throw new PstError('--older-than needs a number of days', { code: 'USAGE', exitCode: 2 });
      }
      const apply = flag('--apply');
      const r = await prune(cfg.postgres.url, { apply, olderThanDays });
      if (!r.drops.length && !r.staleRows.length) { process.stdout.write('nothing to prune\n'); return 0; }
      for (const d of r.drops) {
        process.stdout.write(`${d.skipped ? 'skip ' : apply ? 'dropped ' : 'would drop '}${d.db}  (${d.skipped ?? d.why})\n`);
      }
      for (const s of r.staleRows) process.stdout.write(`${apply ? 'forgot' : 'would forget'} registry row ${s} (database already gone)\n`);
      if (!apply) process.stdout.write('\ndry run: nothing was changed. Add --apply to do it.\n');
      return 0;
    }
    case 'init': {
      let root;
      try { root = gitToplevel(process.cwd()); } catch { root = process.cwd(); }
      await init(root, { yes: flag('--yes') || flag('-y') });
      return 0;
    }
    case '--version': case '-v': {
      const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
      process.stdout.write(`${pkg.version}\n`);
      return 0;
    }
    case undefined: case 'help': case '--help': case '-h':
      process.stdout.write(`${USAGE}\n`);
      return cmd ? 0 : 2;
    default:
      throw new PstError(`unknown command "${cmd}"\n${USAGE}`, { code: 'USAGE', exitCode: 2 });
  }
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (err) => {
    if (err instanceof PstError) {
      process.stderr.write(`pst: ${err.message}\n`);
      if (err.hint) process.stderr.write(`pst: → ${err.hint}\n`);
      process.exitCode = err.exitCode;
    } else {
      process.stderr.write(`pst: unexpected error: ${redact(err?.stack ?? err)}\n`);
      process.exitCode = 1;
    }
  },
);
