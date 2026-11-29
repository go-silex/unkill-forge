import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inCoverageScope, worktreePaths } from './source-scope.ts'

interface Count {
  total: number
  covered: number
}
type Report = Record<string, Record<string, unknown> | undefined>

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const metrics = ['statements', 'branches', 'functions', 'lines']
const root = join(import.meta.dir, '..')

function expectedFiles() {
  return [...worktreePaths()]
    .filter((path) => inCoverageScope(path) && existsSync(join(root, path)))
    .map((path) => join(root, path))
}

function counts(value: unknown, label: string): Count {
  const count = value as Partial<Count> | undefined
  if (
    !Number.isSafeInteger(count?.total) ||
    (count?.total ?? -1) < 0 ||
    !Number.isSafeInteger(count?.covered) ||
    (count?.covered ?? -1) < 0 ||
    (count?.covered ?? 0) > (count?.total ?? 0)
  ) {
    throw new Error(`${label}: missing or invalid Istanbul coverage counts`)
  }
  return count as Count
}

try {
  const floors: Record<string, unknown> = read('../config/coverage-floors.json')
  const { total, ...reports }: Report = read('../coverage/coverage-summary.json')
  const files = expectedFiles()
  if (!files.length) throw new Error('no first-party source files found')
  for (const path of files) {
    if (!Object.hasOwn(reports, path)) throw new Error(`missing Istanbul coverage record for ${path}`)
  }
  for (const metric of metrics) {
    const floor = floors[metric]
    if (typeof floor !== 'number' || !Number.isInteger(floor) || floor < 0 || floor > 100) {
      throw new Error(`${metric}: expected an integer floor between 0 and 100`)
    }
    const count = counts(total?.[metric], metric)
    let fileTotal = 0
    let fileCovered = 0
    for (const path of files) {
      const file = counts(reports[path]?.[metric], `${path}: ${metric}`)
      fileTotal += file.total
      fileCovered += file.covered
    }
    if (!count.total || count.total !== fileTotal || count.covered !== fileCovered) {
      throw new Error(`${metric}: report totals do not match first-party file coverage`)
    }
    if (count.covered * 100 < floor * count.total) {
      const measured = ((count.covered * 100) / count.total).toFixed(2)
      console.error(
        `check-coverage-floors: ${metric} ${measured}% (${count.covered}/${count.total}) < ${floor}%`,
      )
      process.exitCode = 1
    }
  }
  if (!process.exitCode) console.log('check-coverage-floors: all four baseline floors met')
} catch (error) {
  console.error(`check-coverage-floors: ${(error as Error).message}`)
  process.exit(1)
}
