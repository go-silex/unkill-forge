import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const coverage: { include: string[]; exclude: string[] } = JSON.parse(
  readFileSync(join(root, 'config/coverage-scope.json'), 'utf8'),
)
// Bun.Glob matches dot-prefixed segments, like Vitest's coverage globs ({ dot: true }).
export const matchesGlob = (path: string, pattern: string) => new Bun.Glob(pattern).match(path)

export function worktreePaths() {
  const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  })
  return new Set(paths.split('\0').filter(Boolean))
}

export const inLengthScope = (path: string) =>
  /\.(?:[cm]?[jt]s|[jt]sx)$/.test(path) &&
  !/(?:^|\/)(?:test|tests|__tests__|__fixtures__)\//.test(path) &&
  !/\.(?:test|spec|d)\.[^.]+$/.test(path)

export const inCoverageScope = (path: string) =>
  coverage.include.some((pattern) => matchesGlob(path, pattern)) &&
  !coverage.exclude.some((pattern) => matchesGlob(path, pattern))
