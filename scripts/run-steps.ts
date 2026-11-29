import { join } from 'node:path'

const root = join(import.meta.dir, '..')

/** Runs each command from the repository root in order and exits with the first failing status. */
export function runSteps(...steps: string[][]) {
  for (const cmd of steps) {
    const { exitCode } = Bun.spawnSync(cmd, { cwd: root, stdio: ['inherit', 'inherit', 'inherit'] })
    if (exitCode !== 0) process.exit(exitCode ?? 1)
  }
}
