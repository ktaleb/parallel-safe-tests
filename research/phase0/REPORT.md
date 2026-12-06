# Phase 0: teardown of existing tools

Date: 2026-12-06. Everything below ran inside Docker containers under WSL
(`compose.yml` in this folder): Postgres 17.6, Redis 7.4.5, PgBouncer 1.24.1
(transaction mode), and a `node:22-bookworm` lab box. Nothing was installed on
the Windows host. Every script named here is in this folder and runs inside the
lab container (`docker exec pst-phase0-lab-1 bash /phase0/<script>`).

## Tools and exact versions

| Tool | Source | Version tested | How installed (inside the lab only) |
|---|---|---|---|
| wt | github.com/Tokenbooks/wt, npm `@tokenbooks/wt` | 0.6.1 (repo HEAD b2c86431) | `npm pack` + `npm i -g --ignore-scripts`. The package has no preinstall/install/postinstall script; `prepare` runs only for git installs. |
| isola | github.com/cyucelen/isola | 0.7.1 (binary commit 40a0623d) | release tarball, sha256 checked against `checksums.txt`; tarball has no install script. |
| werksfeer | github.com/DefactoSoftware/werksfeer | commit dc272b24 (no releases) | `install.sh` from a clone at that commit. Read first: it copies the script, 3 shell modules and a hook template into `/usr/local/bin` and `~/.local/share`; it downloads only when run outside a clone. |

## The fixture

`fixture/`: a Node project whose suite does what real suites do. It truncates a
table, `FLUSHDB`s Redis, writes 100 rows and 50 keys tagged with its own run id,
waits, then asserts it sees only its own data. Three worktrees made with plain
`git worktree add`; `collide.sh N` runs the suite in all three at once, N rounds.

Baseline, no tool (`collide.sh 50 npm test -s`):

```
round 1: FFF
  wt1: [fixture] FAIL postgres: expected 100 rows of mine, found 300 (200 from another run); redis: expected 50 keys of mine, found 50 keys, 10 mine
...
TOTAL: 50 of 50 rounds failed
```

Alone, the suite passes (`[fixture] PASS`).

## Results

| Question | wt 0.6.1 | isola 0.7.1 | werksfeer dc272b24 |
|---|---|---|---|
| Provisions lazily at test time? | **No.** At `wt new` / `wt setup`, or a post-checkout hook you add (Husky). After plain `git worktree add`, nothing happens. | **No.** At `isola up` / `isola accessory up`, or its post-checkout hook (`isola hooks install`; observed working, and it also starts your services). | **No.** At `werksfeer`, or its post-checkout hook (observed working). |
| Isolates Postgres across worktrees? | Yes, once set up: 0 of 50 rounds failed (Postgres only). | Yes: 0 of 50 rounds failed. | **Only for Rails and Elixir projects.** On the Node fixture: "No database cloning needed for project type: node". Made Rails-shaped (empty `Gemfile` + `config/database.yml`): 0 of 50 failed. |
| Isolates Redis on a shared server? | No. Only by running a Redis container per slot (needs Docker; not tested here). Postgres + Redis: 50 of 50 failed. | Yes, one logical DB per worktree. Postgres + Redis: 0 of 50 failed. | No. It gives each worktree its own Redis **port** (6380, 6381, ...), on a server that listens only on 6379: `ECONNREFUSED 172.19.0.2:6381`. |
| Concurrent provisioning safe? | **No.** 3 × `wt setup` at once: all picked slot 1; 2 of 3 failed with `duplicate key value violates unique constraint "pg_database_datname_index"`. | Yes. 3 × `accessory up` at once: 3 distinct DBs, Redis DBs 5, 12, 15. | Yes. 3 × `werksfeer` at once: 3 distinct databases (lock directories with owner pid). |
| Queues two runs in one worktree? | No. Both runs fail ("found 200 (100 from another run)"). | No. Same. | No. Same. |
| Leaves a run running on the template alone? | **No.** It `pg_terminate_backend`s every session on the template, which is the main checkout's own database: the main checkout's running suite died with `57P01 terminating connection due to administrator command`. | **No.** Same, same error on the main checkout's suite. Its docs say the template must be "kept quiescent". | **No.** Same: a session on `fixture_test` was killed (`FATAL: terminating connection due to administrator command`). |
| Prunes orphans? | Yes: `wt prune` (worktrees git marks prunable) and `wt doctor --fix`. **But `doctor --fix` also dropped `fixture_wt9`, a database wt never created**, because the name matched its pattern. | Yes, but only after `git worktree prune`: with the folder deleted by hand, `isola down --prune` said "No orphaned state entries found"; after `git worktree prune` it dropped it. A hand-made database that matched a computed name was **adopted** by `accessory up` ("reuse if present") and **dropped** when that worktree was pruned. | Yes, record-based: `werksfeer --prune` dropped the deleted worktree's two databases and left a hand-made look-alike alone ("have no record on this machine and were left"). |
| Survives `kill -9`? | No run-time lock exists, so a killed test run leaves nothing. `kill -9` of `wt setup` at 50-250 ms: rerun succeeded every time. | Same: nothing at run time. `kill -9` of `accessory up` at 20 ms-400 ms: rerun succeeded every time. | Nothing at run time. `kill -9` of `werksfeer` at 0.3-2.5 s: once left a lock dir, which the rerun removed ("Removing stale werksfeer lock of process 61557"); rerun succeeded every time. |
| Works through PgBouncer (transaction mode)? | Yes, when the bouncer exposes the `postgres` database (wildcard). With only one database listed: `Setup failed: no such database: postgres`. | Yes (wildcard bouncer). | Yes (wildcard bouncer). |

None of the three uses Postgres advisory locks, so the "advisory lock through a
transaction pooler" failure does not apply to them; it applies to `pst` (see
the plan's requirement 4).

## What this means for pst

- No tool provisions at test time. All three need a setup command or a hook at
  worktree creation. `pst exec` provisioning on first test run is a real gap.
- No tool queues two runs of the same worktree. That is the reference
  implementation's run guard, and nobody has it.
- All three kill sessions on the template. `pst` should never clone from a
  database anyone uses: its own template, built by the migrate command, that
  nothing connects to except to build it.
- Two of three can drop a database they did not create (wt by name pattern,
  isola by adopting a same-named one). The registry-only rule in the plan is
  the right one.
- Only isola isolates Redis on a shared server, by owning one DB per worktree.
  It does not flush or lease per run.

## npm name

- `parallel-safe-tests`: free (`npm view` → `404 Not Found`).
- Fallback: `worktree-safe-tests`: free (`404`). A scoped name under the publishing account is always available.
- `pst` the package exists ("Create mapping functions more easily", 1.0.1) but declares no `bin`, so it does not collide with a `pst` binary.
- Not verifiable before publishing: npm's similar-name rule can refuse a name at publish time.

## Not verified

- wt's Redis isolation (per-slot Docker containers) was not run: it needs Docker inside the lab.
- Only Linux was tested. isola calls Windows support "experimental"; werksfeer is bash-only.
- A first, mistyped run of werksfeer's Postgres-only round (a stray argument after `npm test`) printed 50 of 50 failed; it was a broken command, deleted from `wf-tests3.sh`, and the corrected line printed 0 of 50.
- The lab's Debian psql 15 could not list a v17 server (`d.daticulocale`), so psql 17 was installed in the lab before werksfeer's runs. That was a lab problem, not werksfeer's.
