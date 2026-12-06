#!/usr/bin/env bash
cd /work/repo
PSQL="psql -At postgres://lab:labpw@pg:5432/lab"
dbs(){ $PSQL -c "select coalesce(string_agg(datname,',' order by datname),'') from pg_database where datname like 'fixture%'"; }
echo "### A. plain 'git worktree add' (no hook installed), then npm test in wt1"
(cd /work/wt1 && REDIS_URL= npm test -s | head -1); echo "dbs: $(dbs)"
echo "### B. 'isola accessory up' in all three worktrees AT THE SAME TIME (main checkout idle)"
for i in 1 2 3; do (cd /work/wt$i && isola accessory up > /tmp/iso.$i 2>&1; echo "exit $?" >> /tmp/iso.$i) & done; wait
for i in 1 2 3; do echo "-- wt$i"; tail -3 /tmp/iso.$i; grep -E 'DATABASE_URL|REDIS_URL' /work/wt$i/.env; done
echo "dbs: $(dbs)"; (cd /work/wt1 && isola accessory ls --json | jq -c '.[] | {worktree,accessory,resource}')
