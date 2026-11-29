#!/usr/bin/env bash
# Shell on purpose: hook audits read .lefthook/ as shell and check the program after exec; logic lives in the Bun gate.
exec bun --no-env-file --config=/dev/null scripts/check-install-config.ts
