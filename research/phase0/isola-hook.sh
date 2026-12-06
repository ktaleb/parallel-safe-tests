#!/usr/bin/env bash
bash /phase0/reset-lab.sh >/dev/null; bash /phase0/isola-setup.sh >/dev/null 2>&1
cd /work/repo
echo "### J. 'isola hooks install' once; then plain 'git worktree add' (worktree created with no .env, as git does)"
isola hooks install 2>&1 | tail -2
git worktree add /work/wt40 -b wt40 2>&1 | tail -4
psql -At postgres://lab:labpw@pg:5432/lab -c "select datname from pg_database where datname='fixture_wt40'"
ls -la /work/wt40/.env 2>&1 | tail -1
