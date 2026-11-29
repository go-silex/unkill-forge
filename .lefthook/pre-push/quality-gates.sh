#!/usr/bin/env bash
# Shell on purpose: hook audits read .lefthook/ as shell and check the program after exec; logic lives in the Bun gate.
exec bun --no-env-file scripts/pre-push-quality-gates.ts
