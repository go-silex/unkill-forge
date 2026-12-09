#!/usr/bin/env bash
# Shell on purpose: hook audits read .lefthook/ as shell and check the program after exec; logic lives in the Bun gate.
set -euo pipefail
# Git's hook environment points at the real repository; inherited by fixtures, it can write there.
git_local_env=$(git rev-parse --local-env-vars)
# shellcheck disable=SC2086 # variable names, no spaces
unset $git_local_env
exec bun --no-env-file scripts/pre-push-tests.ts
