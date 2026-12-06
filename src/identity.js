// Which checkout is this? The answer is the real path of the git toplevel:
// symlinks and Windows junctions resolved, and on Windows the path case-folded
// with one separator, so `C:\Repo`, `c:/repo` and a junction to it are one
// identity. The same checkout seen from WSL (/mnt/c/...) and from Windows
// (C:\...) is two identities: the two worlds cannot see each other's paths.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { PstError } from './redact.js';
import { checkOverrideName, worktreeName } from './names.js';

/** `git rev-parse --show-toplevel` in `cwd`. */
export function gitToplevel(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (err) {
    throw new PstError(`not inside a git checkout (${cwd}): ${String(err.stderr || err.message).trim()}`, { code: 'NOT_GIT' });
  }
}

/** Resolve symlinks and junctions with the OS's own resolver. */
export function realPath(p) {
  return fs.realpathSync.native(p);
}

/**
 * Normalise a real path for hashing. Pure, so it is tested for every platform
 * on every platform.
 */
export function normalizePath(p, platform = process.platform) {
  if (platform !== 'win32') return p.length > 1 ? p.replace(/\/+$/, '') : p;
  let s = p.replace(/\//g, '\\');
  if (s.startsWith('\\\\?\\UNC\\')) s = `\\\\${s.slice(8)}`;
  else if (s.startsWith('\\\\?\\')) s = s.slice(4);
  s = s.replace(/(?<!^)\\+/g, '\\');
  if (/^[a-zA-Z]:\\?$/.test(s)) return `${s[0].toLowerCase()}:\\`;
  return s.replace(/\\+$/, '').toLowerCase();
}

/**
 * This checkout's identity: its normalised path and its database name.
 * `PST_NAME` overrides the name (validated); the path is still recorded.
 */
export function resolveIdentity({ cwd = process.cwd(), env = process.env, budget = 0, platform = process.platform } = {}) {
  const top = gitToplevel(cwd);
  const normalized = normalizePath(realPath(top), platform);
  const name = env.PST_NAME ? checkOverrideName(env.PST_NAME, budget) : worktreeName(normalized, budget);
  return { toplevel: top, path: normalized, name, overridden: Boolean(env.PST_NAME) };
}
