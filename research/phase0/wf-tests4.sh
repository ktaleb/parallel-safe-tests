#!/usr/bin/env bash
cd /work/repo
PSQL="psql -At postgres://lab:labpw@pg:5432/lab"
dbs(){ $PSQL -c "select coalesce(string_agg(datname,',' order by datname),'') from pg_database where datname like 'worktree%'"; }
echo "E (cont). wt4 test database exists? $($PSQL -c "select count(*) from pg_database where datname='worktree_repo_wt4_wt4_2dac2e11e3_test'")"
echo "### F. orphans: delete wt3 by hand (no git worktree prune); plus worktree_repo_wt9_wt9_x_test made by hand"
$PSQL -qc 'CREATE DATABASE worktree_repo_wt9_wt9_x_test'; rm -rf /work/wt3
werksfeer --prune 2>&1 | grep -v 'build cache' | tail -6; echo "after: $(dbs)"
echo "### G. kill -9 of 'werksfeer' at increasing delays (new worktree each)"
n=5; for d in 0.3 0.6 1 1.5 2.5; do
  git worktree add -q /work/wt$n -b wt$n
  (cd /work/wt$n && exec werksfeer > /tmp/k.out 2>&1) & p=$!; sleep $d; kill -9 $p 2>/dev/null && k=killed || k=finished; wait $p 2>/dev/null
  locks=$(ls -d /root/.local/share/werksfeer/*.lock /root/.local/share/werksfeer/worktree-locks/* 2>/dev/null | wc -l)
  before=$($PSQL -c "select count(*) from pg_database where datname like 'worktree_repo_wt${n}_%'")
  r=$(cd /work/wt$n && timeout 120 werksfeer 2>&1 | grep -E 'ERROR|WARN|stale' | grep -v 'build cache' | head -2 | tr '\n' ' '); rc=$?
  after=$($PSQL -c "select count(*) from pg_database where datname like 'worktree_repo_wt${n}_%'")
  echo "delay $d: $k; lock dirs left=$locks; dbs after kill=$before; rerun msgs=[$r] dbs after rerun=$after"
  n=$((n+1))
done
