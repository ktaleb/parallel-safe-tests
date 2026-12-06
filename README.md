<h1 align="center">parallel-safe-tests</h1>

<p align="center">
  <b>Run your tests from every git worktree at once. One Postgres, one Redis, no collisions.</b>
</p>

<p align="center">
  <a href="https://github.com/ktaleb/parallel-safe-tests/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/ktaleb/parallel-safe-tests/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Postgres 14–17" src="https://img.shields.io/badge/postgres-14%E2%80%9317-336791">
  <img alt="Node 20+" src="https://img.shields.io/badge/node-%E2%89%A520-339933">
  <img alt="2 dependencies" src="https://img.shields.io/badge/dependencies-pg%20%2B%20redis-informational">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center">
  <img src="docs/assets/hero.svg" alt="Without pst, three worktrees share one test database and 50 of 50 rounds fail. With pst, each worktree gets its own database cloned from a template, and 0 of 50 fail." width="900">
</p>

You and your coding agents each work in a git worktree. Every test suite
empties tables and flushes Redis before it runs, so when two of them run at
once against the same test database, they wipe each other's data and fail at
random.

`pst exec -- npm test` gives each worktree its own database and each run its
own Redis databases, on the servers you already have. No Docker per worktree,
no setup step when a worktree is created.

## Quick start

You need a Postgres you can create databases on (your local dev server is
fine) and, if you use it, a Redis.

**1. Install**

```sh
npm install --save-dev parallel-safe-tests
```

**2. Let it look at your project**

```sh
npx pst init
```

It finds your test runner, your migration tool (Prisma, Drizzle or Knex) and
the database URLs in your `.env` files, then shows you the config it would
write and asks before writing it:

```
Detected: runner vitest, migrations prisma, env files .env

Would write pst.config.json:

{
  "postgres": { "url": "${DIRECT_URL}", "preset": "prisma" },
  "redis": { "url": "${REDIS_URL}" },
  "env": { "DATABASE_URL": "{pg.url}", "DIRECT_URL": "{pg.url}", "REDIS_URL": "{redis.url}" },
  "envFiles": [".env"]
}

Then change your test script (pst does not edit package.json):
  - "test": "vitest run"
  + "test": "pst exec -- vitest run"

Write pst.config.json? [y/N]
```

**3. Put `pst exec --` in front of your test script**, as it suggests.

**4. Run your tests**

```sh
npm test
```

```
pst: building template pst_tpl_3063ac4f992379c6 with `npx prisma migrate deploy` (first run, or the migrations changed)…
pst: template pst_tpl_3063ac4f992379c6 built in 1.1 s
pst: cloned pst_myapp_2bffb2965c from pst_tpl_3063ac4f992379c6
 …then your tests' own output
```

That's it. Run `npm test` in another worktree at the same time: it gets its
own database. Run it twice in the **same** worktree, and the second run waits
for the first instead of breaking it:

```
pst: waiting for this worktree's databases (pst_myapp_2bffb2965c) (0 s so far);
     held by pid 88984 on laptop, running "vitest run" since 2026-12-06T06:38:41Z
```

**The full walkthrough**, with test workers, CI, coding agents and cleanup, is
in the **[guide](docs/guide.md)**.

## How it works

<p align="center">
  <img src="docs/assets/flow.svg" alt="pst exec: identify the checkout, lock it, build the template if migrations changed, clone this worktree's database, lease and flush a Redis block, run your tests." width="900">
</p>

- **One database per worktree**, named from the worktree's real path
  (`pst_myapp_2bffb2965c`) and kept between runs, so later runs add about
  half a second.
- **A template per set of migrations**, built once by *your own* migrate
  command. Change a migration, or switch to a branch with different ones, and
  the worktree's database is re-cloned from a fresh template. Nothing is ever
  migrated in place.
- **A Redis block per run**: a few logical databases (`SELECT 3`), flushed at
  the start, given back when the run ends. Your db 0 is never touched.
- **Locks live in Postgres** (advisory locks), so a crashed run frees them at
  once. There are no lock files to clean up by hand.

Why each choice, and the 28 ways it can go wrong that it handles:
[DESIGN.md](DESIGN.md).

## Proof

Three worktrees run the same suite at the same moment, 50 times. The suite
empties its table and Redis DB, writes its own rows and keys, waits, and
checks it still sees only its own (`scripts/collision-proof.mjs`).

| | Rounds failed |
|---|---|
| One shared test database and Redis DB | **50 of 50** |
| `pst exec` | **0 of 50** |

Same result on Linux with Postgres 14, 15, 16 and 17 in
[CI](https://github.com/ktaleb/parallel-safe-tests/actions/workflows/ci.yml),
and on Windows ([docs/proof/](docs/proof/)).

## Commands

| Command | What it does |
|---|---|
| `pst exec -- <cmd>` | Run `<cmd>` with this worktree's databases. Exits with `<cmd>`'s exit code. |
| `pst status` | This worktree's database, whether it is current, and who is using it. `--all` for every worktree. |
| `pst doctor` | Checks your setup and says what to fix. See [troubleshooting](docs/troubleshooting.md). |
| `pst prune` | Lists databases of worktrees you have deleted. `--apply` drops them. |
| `pst init` | Writes `pst.config.json`, after showing it to you. |

## Configuration

`pst.config.json`, at the root of your repository:

| Key | Default | Meaning |
|---|---|---|
| `postgres.url` | (required) | A **direct** URL (not through PgBouncer) to a role that can create databases. `${VAR}` reads from the environment, then from `envFiles`. |
| `postgres.preset` | | `prisma`, `drizzle` or `knex`: fills in the two keys below. |
| `postgres.migrate` | from preset | The command that migrates an empty database. |
| `postgres.migrations` | from preset | Globs of the files that define your schema. A change re-builds the template. |
| `postgres.perWorker` | `0` | Give each of N test workers a database of its own too ([guide](docs/guide.md#one-database-per-test-worker)). |
| `postgres.extras` | `{}` | More databases per worktree, e.g. `{ "shadow": "empty" }` for Prisma's shadow database. |
| `redis` | | `{ "url": … }`, or `false` if you do not use Redis. |
| `redis.blockSize` | `perWorker` or 1 | Redis DBs per run. |
| `redis.reserve` | `[0]` | Redis DBs pst never touches. |
| `env` | `DATABASE_URL`, `REDIS_URL` | The variables your command gets: `{pg.url}`, `{pg.db}`, `{pg.url:<extra>}`, `{redis.url}`, `{redis.db}`. |
| `envFiles` | `[]` | Files to read `${VAR}`s from (never exported). |
| `waitTimeoutSeconds` | `1800` | How long a run waits for its worktree. `0` fails at once. |
| `allowHosts` | loopback | Servers pst may create databases on. |
| `ci` | `"pass-through"` | With `CI` set, run your command untouched. `"manage"` to use pst in CI too. |

Environment overrides: `PST=off` (run untouched), `PST_NAME`,
`PST_POSTGRES_URL`, `PST_REDIS_URL` (`off` disables Redis),
`PST_WAIT_TIMEOUT`, `PST_IN_CI=manage`.

## Is it safe to point at my dev server?

Yes. That is what it is for.

- pst only creates and drops databases whose names start with `pst_`. One
  function in the code sends DDL, and a test fails the build if anything else
  does.
- It never alters or drops your own databases, and never truncates anything.
- `prune` drops a database only when pst made it (a registry record **and**
  its own comment on the database) **and** no run is using it. A database you
  named `pst_something` yourself is never touched.
- It refuses servers outside `allowHosts`, and refuses to run with
  `NODE_ENV=production`.
- Passwords are blanked out of everything it prints.

## Compared with other tools

Tested side by side on 2026-12-06 with the same suite
([research/phase0/REPORT.md](research/phase0/REPORT.md)). Only what was
observed.

| | [wt](https://github.com/Tokenbooks/wt) 0.6.1 | [isola](https://github.com/cyucelen/isola) 0.7.1 | [werksfeer](https://github.com/DefactoSoftware/werksfeer) | **pst** |
|---|---|---|---|---|
| Works with no setup step when a worktree is created | No | No | No | **Yes** |
| Postgres isolation (3 worktrees × 50 rounds) | ✓ | ✓ | Rails and Elixir only | ✓ |
| Redis isolation on one shared server | ✗ 50/50 failed | ✓ DB per worktree | ✗ port per worktree | ✓ **block per run, flushed** |
| Three worktrees set up at the same moment | ✗ 2 of 3 failed | ✓ | ✓ | ✓ |
| Same worktree run twice at once | ✗ both fail | ✗ both fail | ✗ both fail | ✓ **second waits** |
| Leaves sessions on its template alone | ✗ ended a running suite | ✗ same | ✗ same | ✓ |
| Prune leaves a look-alike database alone | ✗ dropped it | ✗ adopted, then dropped it | ✓ | ✓ |

## Requirements and limits

- Postgres 14 to 17. Node 20 or later. Linux, macOS, Windows.
- Two dependencies: `pg` and `redis`. No install scripts, no telemetry.
- Redis needs Postgres too (its leases are locked there).
- The same checkout opened from WSL and from Windows counts as two worktrees.
- Pooler detection is tested against PgBouncer.
- Not in v1: MySQL, SQLite, ports for dev servers, creating worktrees.

## License

[MIT](LICENSE)
