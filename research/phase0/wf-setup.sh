#!/usr/bin/env bash
set -e
bash /phase0/reset-lab.sh >/dev/null
rm -rf /tmp/werksfeer && git clone -q https://github.com/DefactoSoftware/werksfeer.git /tmp/werksfeer && git -C /tmp/werksfeer checkout -q dc272b2451343e12447a3a886b00e5574ceff038
bash /tmp/werksfeer/install.sh 2>&1 | grep Installed
PSQL="psql -At postgres://lab:labpw@pg:5432/lab"
for d in fixture_dev fixture_test; do $PSQL -qc "CREATE DATABASE $d"; DATABASE_URL=postgres://lab:labpw@pg:5432/$d node /work/repo/migrate.js; done
cd /work/repo
cat > .worktree.toml <<'T'
[database]
base_name = "fixture"
dev_suffix = "_dev"
test_suffix = "_test"
host = "pg"
port = "5432"
user = "lab"
password = "labpw"

[redis]
url = "redis://redis:6379"

[sync]
copy = [".env"]
symlink = ["node_modules"]

[setup]
command = "true"
T
git add -A && git commit -qm werksfeer
for i in 1 2 3; do (cd /work/wt$i && git merge -q main && cp /phase0/fixture/env.js .); done
