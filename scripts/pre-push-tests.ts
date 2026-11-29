// Pre-push gate, exec'd by .lefthook/pre-push/tests.sh on every push.
import { runSteps } from './run-steps.ts'

runSteps(
  ['bun', 'test', './scripts'],
  // Vitest runs the Worker tests in workerd through its Node.js pool.
  ['node', 'node_modules/.bin/vitest', 'run', '--coverage'],
  ['bun', 'scripts/check-coverage-floors.ts'],
)
