# Changelog

## 0.1.0 (unreleased)

First version.

- `pst exec -- <command>`: one Postgres database per git worktree, cloned from
  a template your migrate command builds; one Redis block per run; a run of
  the same worktree waits for the one in progress.
- `pst status`, `pst doctor`, `pst prune`, `pst init`.
- Presets for Prisma, Drizzle and Knex migrations; Vitest and Jest setup files
  for one database per test worker.
- Postgres 14 to 17. Node 20 and later. Dependencies: `pg`, `redis`.
