#!/usr/bin/env bash
# Back to a clean fixture: drop every fixture* database in the LAB server, flush the LAB redis, rebuild repo + 3 worktrees.
PSQL="psql -At postgres://lab:labpw@pg:5432/lab"
for d in $($PSQL -c "select datname from pg_database where datname like 'fixture%'"); do $PSQL -qc "DROP DATABASE \"$d\" WITH (FORCE)"; done
redis-cli -h redis FLUSHALL >/dev/null
rm -rf /work/wt*
bash /phase0/setup-lab.sh >/dev/null 2>&1 && echo "lab reset" && git -C /work/repo worktree list
