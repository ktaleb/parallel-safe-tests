# parallel-safe-tests (`pst`): design

Status: draft for approval. No package code is written yet.

## 1. The problem

Several coding agents work on one repository, each in its own git worktree.
They share one Postgres server and one Redis server. Test suites wipe their
data at the start of a run, so one agent's run deletes another's fixtures
mid-test. The failures look like regressions and are not.

Phase 0 measured it: a suite that truncates, run from 3 plain worktrees at
once, failed in **50 of 50** rounds (`research/phase0/REPORT.md`).

`pst exec -- <test command>` makes that run safe. It needs no change to how the
worktree was created.

## 2. How the reference implementation does it

The reference implementation is a private product's test harness. It has
been in daily use with several agents running at once. It is four pieces:

1. **Identity.** A run works out a database name from where it runs.
   - In a worktree under the agent tool's worktree folder, the name is
     `<base>_<worktree name>_<6 hex of the path>_test`.
   - In the main checkout, each branch other than `main` gets its own database.
     `main` keeps the configured one.
   - The branch is read once per run and passed to every worker process.
   - Names over 63 bytes shorten the base, never the worktree part.
2. **Provisioning.** Before the run, it lists the migrations the database
   has applied and compares them with the migration folder.
   - Missing database or missing migrations: it runs the project's migrate
     script, forward only.
   - The database has a migration the checkout does not (it was migrated from
     another branch): it stops with one line naming the migration.
3. **Run guard**, held for the whole run.
   - The database: a session-level advisory lock, `hashtext('<ns>:<db name>')`,
     on its own connection to the server's maintenance database.
     A second run of the same database waits. It logs every 30 s and gives up
     after 45 minutes.
   - Redis: 16 logical DBs split into 4 blocks of 4. A run leases a free block
     with `SET key NX PX 120000`, renews it every 30 s while it still owns the
     key, and deletes it at the end with compare-and-delete. Each worker uses
     one DB of the block. A worker number past the block is refused, never
     wrapped. A fifth concurrent run waits for a block.
   - CI skips the guard. CI is one run.
4. **Prune.** It lists databases on the server whose names have the isolated
   shape. It keeps any whose slug belongs to a live worktree or a local
   branch, and drops the rest (dry run by default).

### What in it is product-specific (not carried over)

- The data wipe itself: the order of deletes around foreign keys and triggers.
  That is the suite's job. `pst` never truncates.
- A check that the generated ORM client is older than the schema file.
- Blanking outbound-service credentials in tests.
- A warning that the workers' connection pools exceed `max_connections`,
  computed from the app's own pool settings.
- The `*_test` suffix rule, the specific worktree folder convention, the env
  variable names, loading a local env file, and the Redis key names.
- One database per branch in the main checkout. `pst` replaces this with the
  template key (section 3.4): a checkout whose migrations change gets a fresh
  copy, whatever the branch is called.
- Migrating a database forward in place. `pst` never migrates a worktree's
  database. It drops it and clones again.

## 3. The generic design

### 3.1 Commands

| Command | Does |
|---|---|
| `pst exec -- <cmd>` | Find this checkout's identity. Lock it. Make sure its databases and template exist. Lease a Redis block. Export the env variables. Run `<cmd>`, forwarding signals. Release on exit. Exit with `<cmd>`'s code. |
| `pst status` | This checkout's name, databases, template key, holder, and Redis lease. Add `--all` for every registry row. |
| `pst doctor` | Every check in section 5, each with what to do. |
| `pst prune [--older-than <days>] [--apply]` | Dry run by default. Drops only what section 3.8 allows. |
| `npx parallel-safe-tests init` | Detects the runner and migration tool. Shows the config and the one-line script change, and writes only after you confirm. |

Presets for Vitest and Jest are thin wrappers. They are a setup file that
reads `VITEST_POOL_ID` / `JEST_WORKER_ID` and points this worker at its own
database and Redis DB, using values `pst exec` exported. There is no second
code path.

### 3.2 Config: `pst.config.json`

JSON, so that reading it needs no dependency.

```json
{
  "postgres": {
    "url": "postgresql://user@localhost:5432/postgres",
    "migrate": "npx prisma migrate deploy",
    "migrations": ["prisma/migrations/**"],
    "perWorker": 4
  },
  "redis": { "url": "redis://localhost:6379", "blockSize": 4, "reserve": [0] },
  "env": {
    "DATABASE_URL": "{pg.url}",
    "DIRECT_URL": "{pg.url}",
    "SHADOW_DATABASE_URL": "{pg.url:shadow}",
    "REDIS_URL": "{redis.url}"
  },
  "waitTimeoutSeconds": 1800,
  "allowHosts": ["localhost", "127.0.0.1", "::1"]
}
```

- `postgres.url` must be a **direct** URL with CREATEDB.
- Its database (here `postgres`) is the **base database**. `pst` connects to it
  only to create the registry database (section 3.5), and never runs DDL on it.
- `{pg.url}` is `postgres.url` with the database swapped for this run's.
- `{pg.url:shadow}` names an extra, empty managed database for this worktree.
  Named extras are declared once and work like the main one.
- Presets fill in `migrate` and `migrations` for Prisma, Drizzle and Knex.
- Every value can be overridden by an env variable: `PST_NAME`,
  `PST_POSTGRES_URL`, `PST_REDIS_URL`, `PST_WAIT_TIMEOUT`, `PST=off`.
- *(Added in implementation.)* `postgres.url` and `redis.url` may contain
  `${VAR}`, read from the environment first, then from the files listed in
  `envFiles` (e.g. `[".env"]`). Those files are read for expansion only and
  never exported. So the config file holds no password.

### 3.3 Identity

1. Run `git rev-parse --show-toplevel`, then `fs.realpathSync.native` it.
   That resolves symlinks and Windows junctions.
2. On Windows, use backslashes, upper-case the drive letter, then lower-case
   the whole path. On macOS and Linux, use the path as returned.
3. Name = `pst_` + slug + `_` + 10 hex of the sha256 of that path.
   - The slug is the folder's base name, lower-cased, runs of anything outside
     `[a-z0-9]` turned into `_`, and cut so the longest derived name fits 63 bytes.
   - The longest derived name is `<name>_w<NN>` (per-worker) or
     `<name>_<extra>` (named extra), so the extras' suffixes are budgeted up front.
4. `PST_NAME` overrides it. It is checked against the same rules.
5. The name is worked out once, in `pst exec`, and exported. Children never
   recompute it, so a `git switch` mid-run cannot move them.
6. The main checkout is a worktree like any other.

Consequences, to document:
- A moved worktree is a new identity. Its old database becomes an orphan.
- The same checkout from WSL (`/mnt/c/...`) and from Windows (`C:\...`)
  is two identities, with two databases.

### 3.4 Templates

**Template key** = sha256 of:
- the sorted relative paths and contents of the migration files (CRLF
  folded to LF, so a checkout with `core.autocrlf` shares the template;
  found in testing on Windows),
- the migrate command string,
- the server's major version,
- pst's major version.

The template is named `pst_tpl_<16 hex of key>`.

Building it, under the template lock for that key:

1. If the template exists and the registry records it as built, stop: it is ready.
2. Drop any `pst_tplbuild_<key>_*` databases. Under this lock they can only
   be a crashed build.
3. `CREATE DATABASE pst_tplbuild_<key>_<6 random hex>` from `template1`.
4. Run the migrate command with the env pointing at that database.
   - On failure: drop it, and print the command's output and exit code.
     Nothing half-made is left.
5. Wait for the migrate command's connections to the build database to close.
   - If any session is still there after 10 s, fail and name it: pid,
     `application_name`, client address.
6. `ALTER DATABASE … RENAME TO pst_tpl_<key>`, then
   `ALTER DATABASE … WITH ALLOW_CONNECTIONS false IS_TEMPLATE true`.
   Nobody can connect to a template after that, so a clone can never fail
   because something is connected.
7. Record it in the registry.

`pst` never clones from a database anyone else uses. Phase 0 found that all
three existing tools terminate sessions on their template, which is your dev
database, and that killed a running suite.

If a clone still fails with `55006` (source in use), the error names the
sessions on the template and how to stop them.

### 3.5 Registry

- One database, `pst_registry`, inside the prefix.
  - It is created on first use from the base database.
  - `42P04` (already exists) counts as success, so two first runs cannot race.
- All advisory locks live on connections to this database, because advisory
  locks are per database.
- Tables:

| Table | Columns |
|---|---|
| `meta` | `schema_version` |
| `databases` | name, kind (worktree, worker, extra), worktree path, template key, created at, last used at |
| `templates` | key, name, built at, last used at |
| `holders` | name, pid, host, command, started at, child pid |

- On start, pst takes the registry lock and upgrades the schema forward. A
  registry newer than this pst is refused, with the versions printed.
- Every managed database also carries `COMMENT ON DATABASE 'pst:1 <key> <path>'`.
  This lives in a shared catalog, readable without connecting.
- Prune requires **both** the registry row and that comment. A name that only
  looks managed is never dropped.

### 3.6 Locks

- Postgres session-level advisory locks, two-integer form:
  `pg_try_advisory_lock(NS, k)`.
  - `NS` is a fixed 32-bit pst namespace.
  - `k` is the first 32 bits of the sha256 of `kind:name`.
  - The two-integer form never shares a lock with the app's one-`bigint` locks.
- Kinds:

| Lock | Key | Held |
|---|---|---|
| Registry | `registry` | Only while upgrading the schema |
| Template | `tpl:<key>` | Only while building |
| Worktree | `db:<name>` | The whole run |
| Redis DB | `redis-db:<index>`, one per DB of the block | The whole run |

- Lock order is always worktree → template → Redis, so waits cannot deadlock.
- Each held lock lives on its own connection.
  - `application_name` is `pst <pid> <kind>@<host>`, cut to 63 bytes. The
    kind comes before the host so a long hostname is what gets cut (found on
    macOS CI, where `<pid>@<host> <kind>` lost the kind).
  - TCP keepalive is on, and a `SELECT 1` runs every 5 s.
- Waiting means polling `pg_try_advisory_lock` every 500 ms.
  - The first wait message and one every 30 s say what is waited on, who holds
    it (pid, host, command, start time), and how long it has waited. The holder
    comes from `holders`, cross-checked with `pg_locks` ⋈ `pg_stat_activity`.
  - After `waitTimeoutSeconds` (0 = fail at once), it exits with a clear error.
- If a held lock's connection is lost mid-run, pst sends the child SIGTERM,
  waits 10 s, then kills it, and exits with code 75. It does not try to
  reconnect: someone else may already hold the lock.
- A 32-bit hash collision between two names makes them wait for each other.
  That is slower, never unsafe.

### 3.7 Redis

- Data is per-run scratch, so a block is **leased per run**, not owned.
- On start:
  - Read `INFO cluster`, and refuse Redis Cluster.
  - Read `CONFIG GET databases`. If `CONFIG` is disabled, probe `SELECT n`.
  - Refuse a server with only db 0, unless Redis is configured off.
- Blocks are `blockSize` consecutive DB indexes, leaving out `reserve`
  (db 0 by default, so a developer's own data is never flushed).
- A block is leased by taking the advisory lock `redis-db:<index>` for every
  DB index in it. *(Changed in implementation: locking indexes, not block
  numbers, means two configs with different block sizes never lease
  overlapping DBs. The cost: two projects on DIFFERENT Postgres servers that
  share ONE Redis server do not see each other's leases. Documented.)*
  - That is a lock in Postgres guarding Redis. A crash frees it, and no TTL can
    expire under a paused laptop and hand the block to a second run.
  - After the lease, each DB of the block is `SELECT`ed and `FLUSHDB`ed.
- All blocks busy: wait like a database queue, then time out with a clear
  error. Blocks are never shared.
- Exports: `{redis.url}` (the block's first DB) plus `PST_REDIS_DBS=5,6,7,8`.
  The presets give worker n the n-th DB and refuse a worker past the block.

### 3.8 Prune

A database is dropped only when ALL of these hold:

- its name has the prefix,
- it has a registry row and a matching comment,
- its advisory lock can be taken right now (taken, then the database dropped
  `WITH (FORCE)`, then released),
- and one of:
  - its worktree path is gone, or missing from `git worktree list` of the repo
    it was made from;
  - `--older-than` was given and it has not been used for that many days;
  - it is a template no registry row references, and it has not been used in
    the last 10 minutes (a run may be about to clone it; added in
    implementation).

`--apply` is needed to act. The dry run prints the same list with the reason
for each.

### 3.9 Safety

- **One function issues DDL** (`src/ddl.js`): CREATE / DROP / ALTER / RENAME /
  COMMENT, on databases and on the registry's own tables.
  - It checks `^pst_[a-z0-9_]+$`, at most 63 bytes, quotes the identifier, and
    refuses anything else.
  - A unit test reads the SQL passed to every `.query(` call in the shipped
    files and fails the build if any file but `src/ddl.js` sends DDL, or sends
    SQL that is not a literal (built from a variable).
- The base database is never a DDL target. Nothing is ever truncated.
- Refuse a host outside `allowHosts` (defaults: loopback and Unix sockets).
- Refuse when `NODE_ENV=production`.
- Every message and log line goes through `redact()`, which strips the
  password from any URL.
- With `CI` set, the default is pass-through: run the command with the env
  untouched. `PST_IN_CI=manage` opts in.

### 3.10 `pst exec` and processes

- The child is spawned with inherited stdio.
- SIGINT, SIGTERM and SIGHUP are forwarded once each. A Ctrl+C that already
  reached the child through the process group is not sent twice.
- On Windows, pst ignores Ctrl+C itself and waits for the child, which
  receives it from the console.
- *(Found in testing.)* On Windows, Node puts every child in a job object
  that ends the children when the parent dies, so a killed pst cannot leave
  its command running there. The two defences below matter on macOS and Linux.
- pst exits with the child's code. A child killed by a signal gives exit
  128 + signal number.
- **`kill -9` of pst** frees the lock while the child keeps running. Two defences:
  - The holder row records the child's pid. A later run on the same host that
    finds that pid alive waits for it, as if the lock were held.
  - A small detached watchdog process watches pst's pid and kills the child's
    process tree when pst disappears. It runs from the temp folder, never from
    the checkout.
- **`kill -9` of the child**: pst sees the exit, releases everything, and
  exits 137.

## 4. Failure modes handled

| # | Failure | Where it comes from | How pst handles it |
|---|---|---|---|
| 1 | Two worktrees' suites truncate one shared database | Reference | One database per worktree identity |
| 2 | Same worktree run twice at once (two agents, or an agent plus you) | Reference | Worktree advisory lock for the whole run; the second waits and says on whom |
| 3 | Two first runs race to create the same database | Reference, Phase 0 (wt: 2 of 3 failed) | Provisioning happens only under the worktree lock |
| 4 | Two runs build the same template at once | Generic | Template lock; the loser finds it built |
| 5 | A crash leaves a lock held forever | Reference | Session advisory locks die with the connection |
| 6 | Lock taken through a transaction pooler silently means nothing | Plan | Pooled URLs refused (detection in section 6); `doctor` explains |
| 7 | The lock connection drops mid-run, so the run is no longer protected | Plan | Child stopped, exit 75 |
| 8 | `kill -9` of pst leaves its child running unprotected | Plan | Child pid recorded and checked, plus watchdog |
| 9 | A branch's migrations differ from the database's | Reference (migrated from another branch) | Template key differs: drop and re-clone, never migrate in place |
| 10 | A failed migration leaves a half-built template others then clone | Generic | Build under a temporary name; rename only on success |
| 11 | Cloning fails because something is connected to the source | Phase 0 (all three kill those sessions) | Templates refuse connections; pst never touches your databases |
| 12 | Postgres silently truncates names past 63 bytes, so two worktrees share one | Reference | Slug cut, hash always whole; every derived name budgeted |
| 13 | Same folder name in two clones | Reference | Hash of the full real path |
| 14 | Symlink, junction or drive-letter case gives one checkout two names | Plan | realpath (native) plus Windows case folding |
| 15 | `git switch` mid-run sends workers to another database | Reference | Name computed once, exported |
| 16 | Two runs share Redis DBs and flush each other's keys | Reference | Block leased per run under an advisory lock, flushed when leased |
| 17 | More workers than DBs in a block wrap onto another worker's DB | Reference | Preset refuses worker past the block |
| 18 | A TTL lease expires while the holder is paused, and a second run takes it | Reference's TTL design | Advisory-lock lease, no TTL |
| 19 | Key prefixes are not isolation (some queue libraries refuse a prefix) | Reference | Separate logical DBs, not prefixes |
| 20 | Redis Cluster, or a server with only db 0, would make blocks a lie | Plan | Refused loudly unless Redis is off |
| 21 | Prune drops a database the tool never made | Phase 0 (wt and isola did) | Registry row AND comment required; never adopt an existing name |
| 22 | Prune drops a database a run is using | Generic | Must take its lock first |
| 23 | Removed worktrees leave databases forever | Reference | `prune` against `git worktree list` |
| 24 | A waiting run hangs forever | Reference (45 min cap) | Configurable timeout, 0 = fail at once |
| 25 | A tool's DDL reaches a database it does not own | Plan | One DDL function, prefix check, build-failing test |
| 26 | Pointing at a shared or production server by mistake | Plan | Host allowlist, `NODE_ENV=production` refused |
| 27 | Passwords in logs | Plan | `redact()` on every message |
| 28 | CI runs one job per machine and should not pay for any of this | Reference | Pass-through when `CI` is set |

## 5. `doctor` checks

- CREATEDB privilege.
- Pooler detection.
- Postgres server version (14 to 17 supported).
- Redis version and mode.
- Redis `databases`, and how many blocks fit.
- Free disk where readable (`pg_database_size` of the template × worktrees,
  against the data directory's free space when the server is local).
- Orphans, which prune would remove.
- Stale holders: a holder row whose lock is free, or whose pid is gone.
- Registry schema version.
- Config host allowed.
- Each item says what to do about it. The troubleshooting page is generated
  from the same list.

## 6. Open questions (answered 2026-12-06)

All nine were answered "my picks". What was built:

1. **Pooler detection** is by behaviour, not by port or `SHOW pool_mode`.
   Verified in the lab: `SHOW pool_mode` is NOT answered through PgBouncer
   on a client connection (`42704 unrecognized configuration parameter`), and
   `inet_server_port()` is useless behind Docker's port mapping. What works:
   open connection A and read `pg_backend_pid()`; open up to three more
   connections each inside `BEGIN`; if any of them reports A's pid, or A
   reports a different pid on its next statement, server connections are
   being shared, so the URL is pooled. PgBouncer in transaction mode: pooled
   5 of 5 runs. Direct: direct 5 of 5. A SESSION-mode pooler passes, which is
   right: advisory locks work there. A pooler port (6432, 6543) that behaves
   as direct gets a `doctor` warning, not a refusal. Supavisor and RDS Proxy
   are not tested.
2. `perWorker` is fixed in config; the presets refuse a worker past it.
3. Redis client: `redis` (node-redis).
4. Both defences: the child-pid check and the watchdog.
5. `template1`, configurable (`postgres.templateBase`).
6. Redis leases need Postgres. Accepted for v1.
7. Docker hostnames go in `allowHosts`; `init` adds the hosts it finds in
   your env files, and says so.
8. Exit 75 when a lock connection is lost.
9. Clone strategy: the server's default, `postgres.cloneStrategy` to choose.

## 7. Assumptions, as tested

Verified on Postgres 14, 15, 16 and 17 (`research/verify/assumptions.mjs`):

- A template with `ALLOW_CONNECTIONS false IS_TEMPLATE true` refuses
  connections (`55000`) and can still be cloned.
- Session advisory locks are per database: the same key on two databases was
  granted to both. So every pst lock lives on a connection to `pst_registry`.
- `COMMENT ON DATABASE` works for the database's owner and is readable with
  `shobj_description(oid, 'pg_database')` from any database.

Verified on Windows (unit tests): `fs.realpathSync.native` resolves a
directory junction to its target, and an upper-cased path gives the same name.

CI (GitHub Actions, 2026-12-06): unit tests on Linux, macOS and Windows with
Node 20 and 22; the 18 integration tests and the 50-round collision proof on
Linux with Postgres 14-17 and Node 20 and 22 (50/50 failed without pst, 0/50
with, every job); integration on macOS (Postgres 17, Redis; no PgBouncer, 1
skipped) and Windows (the image's Postgres; no Redis or PgBouncer, 2 skipped).

Not verified: Supavisor and RDS Proxy; the two example projects.
