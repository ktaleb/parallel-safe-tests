#!/usr/bin/env bash
cd /work/repo
PSQL="psql -At postgres://lab:labpw@pg:5432/lab"
dbs(){ $PSQL -c "select coalesce(string_agg(datname,',' order by datname),'') from pg_database where datname not in ('lab','postgres','template0','template1')"; }
echo "### B2. 'werksfeer' in all three worktrees AT THE SAME TIME (Rails-shaped fixture)"
for i in 1 2 3; do (cd /work/wt$i && werksfeer > /tmp/wf.$i 2>&1; echo "exit $?" >> /tmp/wf.$i) & done; wait
for i in 1 2 3; do echo "-- wt$i"; grep -E 'ERROR|exit|lone|atabase' /tmp/wf.$i | grep -v 'build cache' | head -6; grep -E 'DATABASE_NAME' /work/wt$i/.env /work/wt$i/.envrc 2>/dev/null; done
echo "dbs: $(dbs)"
