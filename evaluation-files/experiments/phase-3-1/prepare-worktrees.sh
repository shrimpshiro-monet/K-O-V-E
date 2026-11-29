#!/usr/bin/env bash
# Build two isolated arms from the same base commit.
# A = base + shared instrumentation. B = A + creative candidate behaviour.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../.." && pwd)
BASE=$(cd "$REPO" && git rev-parse HEAD)
A_DIR=${1:-"$REPO/../kove-phase31-a"}
B_DIR=${2:-"$REPO/../kove-phase31-b"}
MANIFEST="$HERE/manifest.json"

cd "$REPO"
git worktree add --detach "$A_DIR" "$BASE"
git worktree add --detach "$B_DIR" "$BASE"

cd "$A_DIR"
git apply "$HERE/arm-shared.patch"
git add -A
git commit -m "eval(phase-3-1): shared instrumentation (arm A)"
A_COMMIT=$(git rev-parse HEAD)

cd "$B_DIR"
git apply "$HERE/arm-shared.patch"
git apply "$HERE/arm-b-creative.patch"
git add -A
git commit -m "eval(phase-3-1): creative candidate (arm B)"
B_COMMIT=$(git rev-parse HEAD)

MANIFEST="$MANIFEST" A_COMMIT="$A_COMMIT" B_COMMIT="$B_COMMIT" BASE="$BASE" node -e '
const fs = require("fs");
const path = process.env.MANIFEST;
const data = JSON.parse(fs.readFileSync(path, "utf8"));
data.base_commit = process.env.BASE;
data.arms.A.gitCommit = process.env.A_COMMIT;
data.arms.B.gitCommit = process.env.B_COMMIT;
fs.writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
console.log(`arm A: ${data.arms.A.gitCommit}\narm B: ${data.arms.B.gitCommit}`);
'
