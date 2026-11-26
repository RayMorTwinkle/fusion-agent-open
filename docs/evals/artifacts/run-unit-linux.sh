#!/bin/sh
# Usage: sh docs/evals/artifacts/run-unit-linux.sh REVISION LOCAL_IMAGE
# The image must provide /deps/node_modules installed from the matching lockfile,
# Node 24, git and Python. The actual image used Node 24.22.3 on Debian 12 arm64,
# npm ci --ignore-scripts --no-fund --no-audit, git and python3 (apt).
# Base node:24-bookworm-slim digest used in the run:
# sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
# Local image ID: sha256:7072b15436c4d5e9bf8014394e0044a63bee00c3b6ac2adce5ee0bc6de8690e9
# unit-linux-before.txt e65de7e5 | unit-linux-after.txt ffcabb26 | unit-linux-final.txt 7e517e10
set -eu
test "$#" = 2
revision=$(git rev-parse --verify "$1^{commit}")
snapshot=$(mktemp)
trap 'rm -f "$snapshot"' EXIT
git archive --output="$snapshot" "$revision"
docker run --pull=never --rm -i --network none --cpus=4 "$2" sh -ceu '
  mkdir -p /workspace/fusion-agent
  cd /workspace/fusion-agent
  tar -xf -
  ln -s /deps/node_modules node_modules
  npm test -- --maxWorkers=2 --minWorkers=2 --reporter=dot
' < "$snapshot"
