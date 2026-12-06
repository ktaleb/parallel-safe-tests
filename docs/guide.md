# Guide

From nothing to tests running safely in every worktree, then the parts you
may need later. Each section stands on its own.

- [Before you start](#before-you-start)
- [Set it up](#set-it-up) (5 minutes)
- [Check that it works](#check-that-it-works)
- [Your migrate tool](#your-migrate-tool): Prisma, Drizzle, Knex, anything else
- [One database per test worker](#one-database-per-test-worker)
- [Redis](#redis)
- [Coding agents](#coding-agents)
- [CI](#ci)
- [Cleaning up](#cleaning-up)
- [Removing pst](#removing-pst)
- [When something goes wrong](#when-something-goes-wrong)

## Before you start

You need:

- **Postgres 14 to 17**, local or in Docker, and a role on it that can create
  databases. Your local dev server is fine: pst only ever creates and drops
  databases of its own, all named `pst_…`.
- **The direct URL** to it. If your app connects through PgBouncer, use the
  URL that bypasses it (Prisma calls it `DIRECT_URL`). pst refuses a
  transaction-pooled URL, because its locks would not hold there.
- **Node 20** or later.
- **Redis**, only if your tests use it.

If your Postgres or Redis runs in Docker Compose under a service name (`db`,
`postgres`), see [allowHosts](#postgres-in-docker-compose).

## Set it up

### 1. Install

```sh
npm install --save-dev parallel-safe-tests
```

This adds one command, `pst`. Nothing runs at install time.

### 2. Write the config

```sh
npx pst init
```

`init` reads your `package.json` and `.env` files and shows you what it would
write. It writes `pst.config.json` only when you answer `y`, and never edits
any other file.

```
Detected: runner vitest, migrations prisma, env files .env

Would write pst.config.json:

{
  "postgres": {
    "url": "${DIRECT_URL}",
    "preset": "prisma"
  },
  "redis": {
    "url": "${REDIS_URL}"
  },
  "env": {
    "DATABASE_URL": "{pg.url}",
    "DIRECT_URL": "{pg.url}",
    "REDIS_URL": "{redis.url}"
  },
  "envFiles": [
    ".env"
  ]
}

Then change your test script (pst does not edit package.json):
  - "test": "vitest run"
  + "test": "pst exec -- vitest run"

Write pst.config.json? [y/N]
```

What the config says:

- `postgres.url` is **where pst creates databases**. `${DIRECT_URL}` is read
  from your environment, or from `.env` (listed in `envFiles`), so no password
  ends up in the file. Commit `pst.config.json`.
- `preset` says how to build the schema: `npx prisma migrate deploy`, from the
  files in `prisma/`.
- `env` is **what your tests see**. `{pg.url}` becomes the URL of this
  worktree's own database. List every variable your app or your migrate tool
  reads a database URL from.

### 3. Change your test script

In `package.json`, put `pst exec --` in front of your test command:

```json
"scripts": {
  "test": "pst exec -- vitest run"
}
```

Anything after `--` runs as it would have: `pst exec -- npm run test:e2e`,
`pst exec -- jest --runInBand`, `pst exec -- bash -c "…"`.

### 4. Run it

```sh
npm test
```

The first run in a worktree builds the template and clones it (a few seconds):

```
pst: building template pst_tpl_3063ac4f992379c6 with `npx prisma migrate deploy` (first run, or the migrations changed)…
pst: template pst_tpl_3063ac4f992379c6 built in 1.1 s
pst: cloned pst_myapp_2bffb2965c from pst_tpl_3063ac4f992379c6
```

After that, pst prints nothing and adds about half a second (measured: 0.46 s
against 0.04 s for the bare command, on a laptop with Postgres in Docker).

## Check that it works

**From two worktrees at once.** Open a second worktree and run the tests in
both:

```sh
git worktree add ../myapp-feature
cd ../myapp-feature && npm install && npm test   # while the first one runs
```

The second worktree builds nothing (same migrations, same template) and
clones its own database, `pst_myapp_feature_…`.

**Twice in one worktree.** The second run waits for the first, and says so:

```
pst: waiting for this worktree's databases (pst_myapp_2bffb2965c) (0 s so far);
     held by pid 88984 on laptop, running "vitest run" since 2026-12-06T06:38:41Z
```

**What pst knows about this worktree:**

```sh
npx pst status
```

```
checkout   /home/me/code/myapp
name       pst_myapp_2bffb2965c
template   pst_tpl_3063ac4f992379c6 (built 2026-12-06T06:35:06.410Z)
database   pst_myapp_2bffb2965c  main  current  last used 2026-12-06T06:35:06.540Z
held       no
```

**Is everything set up right?**

```sh
npx pst doctor
```

```
✓ identity         this checkout is /home/me/code/myapp → pst_myapp_2bffb2965c
✓ host             hosts allowed (localhost)
✓ connect          connected to postgresql://postgres:***@localhost:5432/postgres
✓ postgres-version Postgres 17.6
✓ createdb         the role can create databases
✓ pooler           direct connection (no transaction pooler)
✓ registry         registry schema 1 (this pst: 1)
✓ orphans          no orphans
✓ stale-holders    no stale holders
✓ disk             5 managed database(s), 39.8 MB; 120.4 GB free on the data directory
✓ redis-version    Redis 7.4.5
✓ redis-databases  16 logical DBs: 15 block(s) of 1 (db 0 reserved), so 15 run(s) at once
```

Anything marked `!` or `✗` comes with what to do about it.

## Your migrate tool

pst builds each template by running your migrate command against an empty
database, with your `env` pointed at that database. So the command must
**apply migrations without prompting**.

| Tool | `preset` | Runs | Watches |
|---|---|---|---|
| Prisma | `prisma` | `npx prisma migrate deploy` | `prisma/schema.prisma`, `prisma/migrations/**` |
| Drizzle | `drizzle` | `npx drizzle-kit migrate` | `drizzle/**` |
| Knex | `knex` | `npx knex migrate:latest` | `migrations/**` |

Anything else: say it yourself.

```json
"postgres": {
  "url": "${DATABASE_URL}",
  "migrate": "npm run db:migrate && npm run db:seed",
  "migrations": ["db/migrations/**", "db/seed.sql"]
}
```

`migrations` is every file whose change should give you a fresh database.
Seed data that tests rely on can go in the template too: put the seed command
in `migrate` and its files in `migrations`.

**Prisma and `migrate dev`.** If something in your tests runs
`prisma migrate dev`, it needs a shadow database. Add one per worktree:

```json
"postgres": { "url": "${DIRECT_URL}", "preset": "prisma", "extras": { "shadow": "empty" } },
"env": {
  "DATABASE_URL": "{pg.url}",
  "DIRECT_URL": "{pg.url}",
  "SHADOW_DATABASE_URL": "{pg.url:shadow}"
}
```

## One database per test worker

By default the whole run shares one database, which is right for runners that
run test files one at a time, or that isolate with transactions. If your test
**workers** run in parallel and each truncates tables, give each worker its
own database:

```json
"postgres": { "url": "${DIRECT_URL}", "preset": "prisma", "perWorker": 4 }
```

Then let each worker pick its own up.

**Vitest**, in `vitest.config.ts`:

```ts
export default defineConfig({
  test: {
    setupFiles: ['parallel-safe-tests/vitest'],
    maxWorkers: 4, // the same number as perWorker
  },
});
```

**Jest**, in `jest.config.js`:

```js
module.exports = {
  setupFiles: ['parallel-safe-tests/jest'],
  maxWorkers: 4, // the same number as perWorker
};
```

Worker 1 gets `pst_myapp_…_w1`, worker 2 `…_w2`, and so on. A worker past the
number is stopped with a clear message, never quietly given another worker's
database. With Redis on, each worker also gets its own Redis DB (the block is
`perWorker` DBs long).

## Redis

Each run leases a **block** of Redis logical databases (`SELECT 1`,
`SELECT 2`, …), flushes them, and gives them back when it ends. `REDIS_URL`
points at the block's first DB. db 0 is never used, so whatever you keep there
is safe.

- A default Redis has 16 DBs: with one DB per run, 15 runs at once. A 16th
  waits for a free block.
- Need more? Raise `databases` in `redis.conf`.
- Redis Cluster has only db 0, so it cannot be split this way: use a
  standalone Redis for tests, or `"redis": false`.
- Don't use Redis? `"redis": false`.

## Coding agents

Agents run tests in their own worktrees, often several at once, which is the
case pst is for. Tell them to use it: paste the snippet from
[agents.md](agents.md) into your `AGENTS.md` or `CLAUDE.md`. It tells them to
run tests through `pst exec`, to wait when pst says a worktree is busy, and
what exit code 75 means.

## CI

A CI job runs one checkout on its own machine, so by default pst steps aside
there: when the `CI` variable is set, `pst exec -- npm test` runs `npm test`
with your environment untouched. Your existing CI setup keeps working.

To use pst in CI as well (for example, several jobs sharing one database
server), set `"ci": "manage"` in the config, or `PST_IN_CI=manage` in the
job.

## Postgres in Docker Compose

pst creates databases only on servers you allow. By default that is your own
machine (`localhost`, `127.0.0.1`, `::1`) and Unix sockets. If your tests
reach Postgres or Redis by a Compose service name, add it:

```json
"allowHosts": ["localhost", "127.0.0.1", "::1", "db", "redis"]
```

`init` does this for you when your `.env` uses such a name, and says so.
Never add a shared or production server.

## Cleaning up

Each worktree keeps its database between runs, and each set of migrations
keeps its template. When you delete worktrees, their databases stay behind
until you prune:

```sh
npx pst prune            # lists what it would drop, and why
npx pst prune --apply    # drops it
```

```
would drop pst_feature_x_7c1d0a9e2f  (worktree /home/me/code/feature-x: its folder is gone)
would drop pst_tpl_a4c6c486156413c7  (template no worktree uses)

dry run: nothing was changed. Add --apply to do it.
```

`--older-than 30` also drops databases of worktrees not tested in 30 days.
A database a run is using right now is never dropped.

## Removing pst

1. Take `pst exec --` out of your test script.
2. Drop what it made: `npx pst prune --older-than 0 --apply` drops every
   worktree database not in use. Templates are kept for 10 minutes after
   their last use (a run may be about to clone one), so run the same command
   again after that to drop them.
3. pst keeps its records in one database, `pst_registry`. Drop it last:
   `DROP DATABASE pst_registry;`
4. `npm uninstall parallel-safe-tests` and delete `pst.config.json`.

## When something goes wrong

Run `npx pst doctor`. Every check it prints is explained, with the fix, in
[troubleshooting.md](troubleshooting.md). Common ones:

| You see | It means | Do |
|---|---|---|
| `goes through a transaction-mode pooler` | `postgres.url` is the PgBouncer URL | Use the direct URL |
| `cannot create databases` | The role lacks CREATEDB | `ALTER ROLE <role> CREATEDB;` |
| `waiting for this worktree's databases` | Another run of this worktree is going | Wait, or see who with `pst status` |
| `the migrate command failed` | Your migrations fail on an empty database | Its output follows; fix and rerun |
| exit code `75` | The lock's connection dropped mid-run | Run again |
| `not in allowHosts` | The server is not on your machine | Add it to `allowHosts` if it is disposable |

To run a command without pst for a moment: `PST=off npm test`.
