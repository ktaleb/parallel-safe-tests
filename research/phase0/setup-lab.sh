#!/usr/bin/env bash
# Runs INSIDE the lab container. Builds the fixture repo and three plain worktrees.
set -euo pipefail
apt-get update -qq >/dev/null && apt-get install -y -qq postgresql-client jq redis-tools >/dev/null
git config --global user.email lab@example.invalid; git config --global user.name lab
git config --global init.defaultBranch main
rm -rf /work/repo /work/wt1 /work/wt2 /work/wt3
mkdir -p /work/repo && cp /phase0/fixture/{package.json,env.js,migrate.js,test.js,.gitignore} /work/repo/
cd /work/repo && cp /phase0/fixture/env.main .env
npm install --silent --no-audit --no-fund --ignore-scripts
git init -q && git add -A && git commit -qm fixture
psql postgres://lab:labpw@pg:5432/lab -qc 'DROP DATABASE IF EXISTS fixture' -c 'CREATE DATABASE fixture'
npm run -s migrate
for i in 1 2 3; do git worktree add -q /work/wt$i -b wt$i; cp .env /work/wt$i/.env; ln -s /work/repo/node_modules /work/wt$i/node_modules; done
git worktree list
