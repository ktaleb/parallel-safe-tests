#!/usr/bin/env bash
cd /work/repo
echo "### A. plain 'git worktree add' then npm test, no wt command run"
grep DATABASE_URL /work/wt1/.env
echo "### B. 'wt setup' in all three worktrees AT THE SAME TIME"
for i in 1 2 3; do (cd /work/wt$i && wt setup --no-install > /tmp/wtsetup.$i 2>&1; echo "wt$i exit $?" >> /tmp/wtsetup.$i) & done; wait
for i in 1 2 3; do echo "-- wt$i"; tail -4 /tmp/wtsetup.$i; grep DATABASE_URL /work/wt$i/.env; done
echo "-- registry:"; jq -c '.allocations // . ' /work/repo/.worktree-registry.json | head -5
psql -At postgres://lab:labpw@pg:5432/lab -c "select datname from pg_database where datname like 'fixture%' order by 1"
