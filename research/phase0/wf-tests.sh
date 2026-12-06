#!/usr/bin/env bash
cd /work/repo
PSQL="psql -At postgres://lab:labpw@pg:5432/lab"
dbs(){ $PSQL -c "select coalesce(string_agg(datname,',' order by datname),'') from pg_database where datname like 'fixture%' or datname like 'worktree%' or datname like 'repo%'"; }
echo "### A. plain 'git worktree add' (no hook), npm test in wt1"
(cd /work/wt1 && REDIS_URL= npm test -s | head -1)
echo "### B. 'werksfeer' in all three worktrees AT THE SAME TIME"
for i in 1 2 3; do (cd /work/wt$i && werksfeer > /tmp/wf.$i 2>&1; echo "exit $?" >> /tmp/wf.$i) & done; wait
for i in 1 2 3; do echo "-- wt$i"; grep -E 'ERROR|WARN|exit|lone|atabase' /tmp/wf.$i | head -6; grep -E 'DATABASE_NAME|REDIS' /work/wt$i/.env; done
echo "dbs: $(dbs)"
