#!/usr/bin/env bash
set -euo pipefail
cd /tmp
base=https://github.com/cyucelen/isola/releases/download/v0.7.1
curl -fsSLO $base/isola_0.7.1_linux_amd64.tar.gz; curl -fsSLO $base/checksums.txt
grep isola_0.7.1_linux_amd64.tar.gz checksums.txt | sha256sum -c -
mkdir -p isola && tar xzf isola_0.7.1_linux_amd64.tar.gz -C isola && ls isola
install -m755 isola/isola /usr/local/bin/isola
isola version
