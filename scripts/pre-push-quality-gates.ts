// Pre-push gate, exec'd by .lefthook/pre-push/quality-gates.sh on every push.
import { runSteps } from './run-steps.ts'

runSteps(
  ['bun', 'node_modules/.bin/biome', 'ci', '.'],
  ['bun', 'scripts/check-file-length.ts'],
  ['bun', 'scripts/check-migrations.ts'],
  ['bun', 'scripts/build-reading-room.ts', '--check'],
  ['bun', 'scripts/check-worker-scope.ts'],
  ['bun', 'node_modules/.bin/knip', '--no-progress'],
  ['bun', 'node_modules/.bin/tsc', '--noEmit'],
  ['bun', 'node_modules/.bin/tsc', '--noEmit', '-p', 'scripts'],
  ['bun', 'node_modules/.bin/tsc', '--noEmit', '-p', 'src/reading-room/browser'],
)
