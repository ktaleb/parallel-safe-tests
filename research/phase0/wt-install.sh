#!/usr/bin/env bash
set -euo pipefail
cd /tmp && npm pack @tokenbooks/wt@0.6.1 --silent >/dev/null && tar xzf tokenbooks-wt-0.6.1.tgz
echo "package scripts that npm would run on install:"; jq '.scripts | {preinstall,install,postinstall}' package/package.json
npm i -g --ignore-scripts /tmp/tokenbooks-wt-0.6.1.tgz --silent --no-audit --no-fund
wt --version
cd /work/repo
cat > wt.config.json <<'J'
{ "baseDatabaseName": "fixture", "baseWorktreePath": ".worktrees", "portStride": 100, "maxSlots": 50,
  "services": [], "dockerServices": [],
  "envFiles": [ { "source": ".env", "patches": [ { "var": "DATABASE_URL", "type": "database" } ] } ],
  "postSetup": [], "autoInstall": false }
J
echo .worktree-registry.json >> .gitignore; git add -A; git commit -qm "wt config"
for i in 1 2 3; do (cd /work/wt$i && git merge -q main); done
