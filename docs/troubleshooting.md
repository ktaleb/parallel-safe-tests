# Troubleshooting

Start with `pst doctor`. Each line it prints has an id; the sections below use
the same ids. `✓` is fine, `!` is a warning, `✗` fails `doctor` (exit 1).

## host

**"refusing … host … is not in allowHosts"**. pst creates and drops
databases, so by default it only talks to loopback (`localhost`, `127.0.0.1`,
`::1`) and Unix sockets. A Docker Compose service name (`db`, `postgres`) is
not loopback: add it to `allowHosts` in `pst.config.json` if that server is
disposable. **"NODE_ENV=production"**: pst refuses to run at all with it set.

## connect

pst could not reach `postgres.url`. Check the server is running and the URL is
right. With Docker under WSL, start WSL (and the containers) after a reboot.

## postgres-version

pst is tested on Postgres 14 to 17. Older servers lack
`DROP DATABASE … WITH (FORCE)`, which pst needs.

## createdb

The role in `postgres.url` must be able to create databases:
`ALTER ROLE <role> CREATEDB;`

## pooler

**✗ "goes through a transaction-mode pooler"**. pst's locks are Postgres
session advisory locks. Through a transaction pooler (PgBouncer, Supavisor,
RDS Proxy in transaction mode), a session lock stays on a server connection
that goes back to the pool after each statement, so it protects nothing. pst
detects this by behaviour (the same client sees two server sessions, or two
clients see one) and refuses. Use the direct URL (often `DIRECT_URL`).

**! "port 6432 is a common pooler port, but the connection behaved like a
direct one"**. A session-mode pooler is fine: locks work there. Nothing to do.

Detection is tested against PgBouncer only.

## registry

pst keeps its own records in a database named `pst_registry` on your server.
"registry schema N (this pst: M)" with N > M means a newer pst wrote it:
upgrade parallel-safe-tests.

## orphans

Databases whose worktree is gone (folder deleted, or not in
`git worktree list`), or templates nothing uses. `pst prune` lists them with
the reason; `pst prune --apply` drops them. pst only ever drops a database
that has both a registry row and its own comment, and whose lock it can take
at that moment. A database you made by hand with a `pst_` name is never
dropped (and never used: pst refuses to adopt it).

## stale-holders

A record of a run that ended without cleaning up (for example after
`kill -9`). Harmless: the next run on that worktree overwrites it.

## disk

How much space pst's databases take. Free space is shown when the data
directory is readable from your machine. Each worktree costs about one copy
of the template. `pst prune --apply` frees what is no longer needed.

## redis-version, redis-databases

pst gives each run a block of Redis logical databases and flushes it first.
- **Cluster mode** has only db 0: refused. Use a standalone Redis for tests,
  or `"redis": false`.
- **Too few databases**: raise `databases` in `redis.conf` (default 16), lower
  `redis.blockSize`, or remove entries from `redis.reserve`.
- db 0 is reserved by default, so your own data there is never flushed.

## Other messages

- **"waiting for this worktree's databases … held by pid N on HOST, running
  "…" since …"**: another run of the SAME checkout is in progress (a second
  agent, or you). pst waits up to `waitTimeoutSeconds` (default 1800, or
  `PST_WAIT_TIMEOUT`; 0 = fail at once).
- **"the command of a pst that was killed … is still running"**: a pst was
  killed with `kill -9` and its test command is still going. pst waits for it.
- **exit code 75, "lost the connection holding …"**: the lock's connection
  dropped (server restart, network). The run was no longer protected, so pst
  stopped the command. Run again.
- **"a database named pst_… exists that pst did not build"**: a database with
  pst's name and no pst record. Drop it yourself if it is not needed, or pick
  another name with `PST_NAME`.
- **"the migrate command failed (exit N); nothing was kept"**: the last 40
  lines of its output follow. The half-built template was dropped.
- **"the migrate command left sessions open on pst_tplbuild_… after it
  exited"**: something it started kept a connection for more than 10 s.
- **"cannot clone … something is connected to its source"**: a session on the
  template (only possible if someone re-enabled connections to it). pst never
  ends other people's sessions; end them yourself.
- **Same checkout, two databases, WSL and Windows**: `/mnt/c/repo` from WSL
  and `C:\repo` from Windows are two identities. Run your tests from one side.
- **A moved worktree** is a new identity; the old database becomes an orphan
  for `pst prune`.
