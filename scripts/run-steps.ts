import { constants } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')

/** Runs each command from the repository root in order and exits with the first failing status. */
export function runSteps(...steps: string[][]) {
  for (const cmd of steps) {
    const { exitCode, signalCode } = Bun.spawnSync(cmd, {
      cwd: root,
      stdio: ['inherit', 'inherit', 'inherit'],
    })
    if (exitCode === 0) continue
    // A child killed by a signal exits like it would under a shell: 128 + signal number.
    const signal = typeof signalCode === 'string' ? constants.signals[signalCode] : signalCode
    process.exit(exitCode ?? (signal ? 128 + signal : 1))
  }
}
