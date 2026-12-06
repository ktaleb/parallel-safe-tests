# parallel-safe-tests

Run your test suite from several git worktrees at once (you, plus three coding
agents) against **one** Postgres and **one** Redis, without the runs wiping
each other's data.

Test suites assume they own their database: they truncate tables and flush
Redis. Two worktrees pointed at the same test database break each other at
random, and nothing tells you why.

```sh
npm install --save-dev parallel-safe-tests
npx parallel-safe-tests init        # shows the config it would write, writes it on yes
npx pst exec -- npm test            # or put `pst exec --` in front of your test script
```

## What it looks like

Three worktrees run the same suite at the same moment, 50 times. The suite
empties its table and its Redis DB, writes its own rows and keys, waits, and
checks that it still sees only its own.

Without pst, one shared test database and Redis DB (the usual setup):

```
WITHOUT pst (one shared database and Redis DB): 50 of 50 rounds failed, 0 passed
  round 1: FAIL 100172-e57gut: items: [{"run":"54028-4y4991","n":100},{"run":"100172-e57gut","n":100},
           {"run":"53520-bljsj3","n":100}]; redis: 150 keys, 100 foreign | …
```

With `pst exec`:

```
WITH pst exec: 0 of 50 rounds failed, 50 passed
```

(`scripts/collision-proof.mjs`; the full output is in
[docs/proof/](docs/proof/).)

## What it does

`pst exec -- <command>`:

1. Works out which checkout this is (the real path of the git toplevel,
   symlinks and Windows junctions resolved).
2. Takes a lock for this worktree. A second run of the **same** worktree (two
   agents, or an agent and you) waits, and says who it is waiting for:
   ```
   pst: waiting for this worktree's databases (pst_app_338f4f1436) (0 s so far);
        held by pid 88984 on laptop, running "npm test" since 2026-12-06T06:38:41Z
   ```
3. Makes sure a **template** exists for your current migrations: an empty
   database your own migrate command (`prisma migrate deploy`,
   `drizzle-kit migrate`, `knex migrate:latest`, anything) built once. A
   branch with different migrations gets its own template.
4. Gives this worktree its own database, cloned from that template. When the
   migrations change, it is dropped and cloned again, never migrated in place.
5. Leases a block of Redis logical databases for this run and flushes it.
6. Sets `DATABASE_URL` and `REDIS_URL` (or whatever you configure), runs your
   command, forwards signals, holds everything until it exits, and exits with
   its code.

Nothing has to run when a worktree is created: the first test run does it.

## Setup

`npx parallel-safe-tests init` looks for Vitest or Jest, Prisma, Drizzle or
Knex, and the database URLs in your `.env` files. It prints the
`pst.config.json` it would write and the one-line change to your test script,
and writes only `pst.config.json`, only after you say yes. It never edits
`package.json`.

A config:

```json
{
  "postgres": { "url": "${DIRECT_URL}", "preset": "prisma" },
  "redis": { "url": "redis://localhost:6379" },
  "envFiles": [".env"],
  "env": { "DATABASE_URL": "{pg.url}", "DIRECT_URL": "{pg.url}", "REDIS_URL": "{redis.url}" }
}
```

- `postgres.url`: a **direct** URL (not through a transaction pooler) to a role
  that can create databases. `${VAR}` is read from the environment, then from
  `envFiles`, so no password needs to be in the file.
- `preset`: `prisma`, `drizzle` or `knex`. Or set `migrate` (the command) and
  `migrations` (globs of the files that define the schema) yourself.
- `env`: what your command gets. `{pg.url}`, `{pg.db}`, `{pg.url:<extra>}`,
  `{redis.url}`, `{redis.db}`.
- `postgres.perWorker: N` gives each of N test workers its own database too,
  with the setup file `parallel-safe-tests/vitest` or `parallel-safe-tests/jest`
  (see [examples/](examples/)). A worker past N is refused, never wrapped onto
  another worker's database.
- `postgres.extras: { "shadow": "empty" }` adds more databases per worktree
  (a Prisma shadow database, say), used as `{pg.url:shadow}`.
- `redis: false` if you do not use Redis. `redis.blockSize` (default: 1, or
  `perWorker`), `redis.reserve` (default `[0]`: your own db 0 is never
  flushed).
- `waitTimeoutSeconds` (default 1800; 0 = fail at once), `allowHosts`
  (default loopback only), `ci` (`"pass-through"` by default).

Environment: `PST_NAME` (choose the database name), `PST_POSTGRES_URL`,
`PST_REDIS_URL` (`off` to disable), `PST_WAIT_TIMEOUT`, `PST=off` (run the
command untouched). With `CI` set, pst runs your command untouched unless
`"ci": "manage"` or `PST_IN_CI=manage`.

## Commands

| Command | What it does |
|---|---|
| `pst exec -- <cmd>` | Run `<cmd>` with this checkout's databases (above). |
| `pst status [--all]` | This checkout's name, template, databases, and who holds it. `--all`: every worktree, template and holder. |
| `pst doctor` | Checks the setup: CREATEDB, a pooled URL, versions, Redis databases, disk, orphans, stale holders. Exits 1 on a failed check. See [troubleshooting](docs/troubleshooting.md). |
| `pst prune [--apply] [--older-than <days>]` | Drops databases whose worktree is gone, and templates nothing uses. A dry run unless `--apply`. |
| `pst init [--yes]` | Writes `pst.config.json` after showing it. |

## Safety

- pst only creates, drops or renames databases whose names start with `pst_`.
  One function sends DDL, and a test fails the build if any other code does.
- It never connects to, alters or drops the database in your URL, or any of
  your own databases. It never truncates anything.
- `prune` drops a database only if pst's registry has a record of it AND the
  database carries pst's own comment AND its lock is free at that moment. A
  database you made with a `pst_` name is never dropped, and never used.
- It refuses hosts outside `allowHosts`, and refuses to run at all with
  `NODE_ENV=production`.
- Passwords are removed from every message it prints.
- If the connection holding a lock drops mid-run, the run is no longer
  protected: pst stops your command and exits 75.
- If pst itself is killed with `kill -9`, a small watchdog stops your command,
  and the next run waits for it if it is somehow still running. (On Windows,
  Node ends a killed process's children itself.)

## For coding agents

Paste [docs/agents.md](docs/agents.md) into your `AGENTS.md` or `CLAUDE.md`.

## Compared with other tools

Three tools that give worktrees their own databases, tested in a Docker lab on
2026-12-06 with the same suite ([research/phase0/REPORT.md](research/phase0/REPORT.md)):
wt 0.6.1, isola 0.7.1, werksfeer (commit dc272b24). Only what was observed.

| | wt | isola | werksfeer | pst |
|---|---|---|---|---|
| Sets up at test time, no setup step or hook | No | No | No | Yes |
| Postgres isolation, 3 worktrees × 50 rounds | 0 of 50 failed | 0 of 50 failed | 0 of 50 failed, Rails and Elixir projects only | 0 of 50 failed |
| Redis isolation on one shared server | No (50 of 50 failed) | Yes, a DB per worktree | No (a port per worktree) | Yes, a block per run, flushed |
| Three first setups at once | 2 of 3 failed | OK | OK | OK (tested) |
| Second run of the same worktree | Both fail | Both fail | Both fail | Waits, names the holder |
| Leaves sessions on its template alone | No: ended a running suite | No: same | No: same | Its template accepts no connections |
| Prune leaves a look-alike database alone | No: `doctor --fix` dropped one | No: adopted, then dropped one | Yes | Yes (tested) |

## Requirements and limits

- Postgres 14 to 17, Node 20 or later. Dependencies: `pg` and `redis` only. No
  install scripts, no telemetry.
- Redis leases are locked in Postgres, so Redis without Postgres is not
  supported. Two projects that use different Postgres servers but one Redis
  server do not see each other's leases: give them different `redis.reserve`.
- The same checkout from WSL (`/mnt/c/…`) and from Windows (`C:\…`) is two
  checkouts with two databases.
- Pooler detection was tested against PgBouncer only.
- Not in v1: MySQL, SQLite, port allocation, creating worktrees, dev servers.

How it works, and why: [DESIGN.md](DESIGN.md).

## License

MIT
