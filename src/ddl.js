// THE ONLY FILE THAT ISSUES DDL. Every CREATE, DROP, ALTER and COMMENT pst
// runs goes through `ddl()`, which refuses any name outside the managed prefix
// and quotes the identifier. test/unit/ddl-scan.test.js fails the build if any
// other file contains DDL. pst never truncates anything.

import { assertManagedName } from './names.js';
import { PstError } from './redact.js';

const BASE_TEMPLATES = new Set(['template0', 'template1']);

/** Quote a managed identifier. Refuses anything else. */
export function ident(name) {
  assertManagedName(name);
  return `"${name}"`;
}

/**
 * Run one DDL operation.
 * @param {import('pg').Client} client
 * @param {'createDatabase'|'dropDatabase'|'renameDatabase'|'markTemplate'|'unmarkTemplate'|'commentDatabase'|'createTable'|'addColumn'} op
 */
export async function ddl(client, op, a) {
  switch (op) {
    case 'createDatabase': {
      // `from` is a managed template or one of Postgres' own two. Read only.
      const from = a.from ?? 'template1';
      const src = BASE_TEMPLATES.has(from) ? from : ident(from);
      return client.query(`CREATE DATABASE ${ident(a.name)} TEMPLATE ${src}${a.strategy ? ` STRATEGY ${strategy(a.strategy)}` : ''}`);
    }
    case 'dropDatabase':
      // FORCE ends leftover sessions on the managed database being dropped.
      // Callers hold that database's lock, so no live run is among them.
      return client.query(`DROP DATABASE IF EXISTS ${ident(a.name)} WITH (FORCE)`);
    case 'renameDatabase':
      return client.query(`ALTER DATABASE ${ident(a.from)} RENAME TO ${ident(a.to)}`);
    case 'markTemplate':
      // Nobody can connect to a template, so cloning it never fails because
      // something is connected, and pst never has to end anyone's session.
      return client.query(`ALTER DATABASE ${ident(a.name)} WITH ALLOW_CONNECTIONS false IS_TEMPLATE true`);
    case 'unmarkTemplate':
      return client.query(`ALTER DATABASE ${ident(a.name)} WITH IS_TEMPLATE false`);
    case 'commentDatabase':
      return client.query(`COMMENT ON DATABASE ${ident(a.name)} IS ${client.escapeLiteral(a.text)}`);
    case 'createTable':
      return client.query(`CREATE TABLE IF NOT EXISTS ${ident(a.name)} (${a.columns})`);
    case 'addColumn':
      return client.query(`ALTER TABLE ${ident(a.table)} ADD COLUMN IF NOT EXISTS ${a.column}`);
    default:
      throw new PstError(`unknown DDL operation ${op}`, { code: 'BAD_DDL' });
  }
}

function strategy(s) {
  const v = String(s).toUpperCase();
  if (v !== 'WAL_LOG' && v !== 'FILE_COPY') throw new PstError(`postgres.cloneStrategy must be WAL_LOG or FILE_COPY`, { code: 'BAD_CONFIG' });
  return v;
}
