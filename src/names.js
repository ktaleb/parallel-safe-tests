// Every name pst creates: worktree databases, their per-worker and extra
// databases, templates, template builds, the registry and its tables. All of
// them start with PREFIX and fit Postgres' 63-byte identifier limit, because
// Postgres silently cuts longer names, and two worktrees whose names agree
// for 63 bytes would then share a database.

import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { PstError } from './redact.js';

export const PREFIX = 'pst_';
export const MAX_IDENT = 63;
export const HASH_LEN = 10;
export const REGISTRY_DB = 'pst_registry';
const MANAGED = /^pst_[a-z0-9_]+$/;
const RESERVED = /^pst_(registry|tpl_|tplbuild_)/;

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** True when `name` is a name pst may create, drop or alter. */
export function isManagedName(name) {
  return typeof name === 'string' && MANAGED.test(name) && Buffer.byteLength(name) <= MAX_IDENT;
}

export function assertManagedName(name) {
  if (!isManagedName(name)) {
    throw new PstError(`refusing to touch "${name}": pst only manages names matching ${MANAGED} of at most ${MAX_IDENT} bytes`, { code: 'UNMANAGED_NAME' });
  }
}

/** Lower-case [a-z0-9_] slug of a folder name; never empty. */
export function slugOf(folder) {
  const s = folder.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return s || 'wt';
}

/**
 * The longest suffix pst appends to a worktree's name: `_w<N>` for per-worker
 * databases and `_<extra>` for named extra databases. Reserved up front, so a
 * derived name never has to be cut.
 */
export function suffixBudget({ perWorker = 0, extras = [] } = {}) {
  const lens = [0];
  if (perWorker > 0) lens.push(`_w${perWorker}`.length);
  for (const e of extras) lens.push(1 + e.length);
  if (perWorker > 0) for (const e of extras) lens.push(`_w${perWorker}_${e}`.length);
  return Math.max(...lens);
}

/** pst_<slug>_<10 hex of the normalised path>, cut so suffixes still fit. */
export function worktreeName(normalizedPath, budget = 0) {
  const hash = sha256(normalizedPath).slice(0, HASH_LEN);
  const base = path.win32.basename(normalizedPath.replace(/\//g, '\\'));
  const room = MAX_IDENT - PREFIX.length - 1 - HASH_LEN - budget;
  if (room < 1) throw new PstError(`no room for a worktree name: suffixes need ${budget} bytes`, { code: 'NAME_BUDGET' });
  const slug = slugOf(base).slice(0, room).replace(/_+$/, '') || 'wt';
  return `${PREFIX}${slug}_${hash}`;
}

/** Validate a PST_NAME override: managed, not reserved, leaves room for suffixes. */
export function checkOverrideName(name, budget = 0) {
  if (!isManagedName(name) || RESERVED.test(name) || Buffer.byteLength(name) + budget > MAX_IDENT) {
    throw new PstError(
      `PST_NAME="${name}" is not usable: it must match ${MANAGED}, not start with pst_registry/pst_tpl_/pst_tplbuild_, ` +
        `and be at most ${MAX_IDENT - budget} bytes (${budget} are kept for per-worker and extra suffixes)`,
      { code: 'BAD_NAME' },
    );
  }
  return name;
}

export const workerDbName = (name, n) => `${name}_w${n}`;
export const extraDbName = (name, extra) => `${name}_${extra}`;
export const templateName = (key) => `pst_tpl_${key.slice(0, 16)}`;
export const buildPrefix = (key) => `pst_tplbuild_${key.slice(0, 16)}_`;
export const buildName = (key) => `${buildPrefix(key)}${randomBytes(3).toString('hex')}`;
