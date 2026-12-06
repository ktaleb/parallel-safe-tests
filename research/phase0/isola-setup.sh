#!/usr/bin/env bash
set -e
cd /work/repo
cat > .isola.toml <<'T'
[services.test]
command = "sleep 86400"
[services.test.env]
DATABASE_URL = "${accessories.database.url}"
REDIS_URL = "${accessories.cache.url}"

[accessories.database]
kind       = "postgres"
server_url = "postgres://lab:labpw@pg:5432/lab"
clone_from = "fixture"
name       = "fixture_${ISOLA_BRANCH_SLUG}"

[accessories.cache]
kind       = "redis"
server_url = "redis://redis:6379"
T
git add .isola.toml && git commit -qm isola
for i in 1 2 3; do (cd /work/wt$i && git merge -q main); done
isola doctor 2>&1 | tail -15
