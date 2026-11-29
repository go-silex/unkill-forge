import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { inLengthScope, worktreePaths } from './source-scope.ts'

const max = 300
const root = join(import.meta.dir, '..')
const ledger = 'config/file-length-exemptions.json'

const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
const gitPaths = (...args: string[]) =>
  git(...args)
    .split('\0')
    .filter(Boolean)
const lines = (text: string) =>
  (text.match(/\n/g)?.length ?? 0) + Number(text.length > 0 && !text.endsWith('\n'))

function readLedger(text: string): Record<string, unknown> {
  const caps = JSON.parse(text)
  if (!caps || typeof caps !== 'object' || Array.isArray(caps)) throw new Error(`${ledger} must be an object`)
  return caps
}

try {
  const { values } = parseArgs({ options: { base: { type: 'string' } } })
  const base = values.base ?? git('merge-base', 'origin/main', 'HEAD').trim()
  const exemptions = new Map(Object.entries(readLedger(readFileSync(join(root, ledger), 'utf8'))))
  const basePaths = new Set(gitPaths('ls-tree', '-r', '-z', '--name-only', base))
  const baseCaps = basePaths.has(ledger) ? readLedger(git('show', `${base}:${ledger}`)) : null
  const errors: string[] = []
  for (const [path, cap] of exemptions) {
    if (!inLengthScope(path) || typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap <= max) {
      errors.push(`${ledger}: invalid exemption for ${path}; expected a source file and a cap above ${max}`)
      continue
    }
    // On the commit introducing the gate, only source already over the cap may be grandfathered.
    const oldCap = baseCaps
      ? Object.hasOwn(baseCaps, path) && baseCaps[path]
      : basePaths.has(path) && lines(git('show', `${base}:${path}`))
    if (typeof oldCap !== 'number' || oldCap <= max) {
      errors.push(`${ledger}: ${path} is not grandfathered; split it instead`)
    } else if (cap > oldCap)
      errors.push(`${ledger}: ${path} cap raised from ${oldCap} to ${cap}; caps only go down`)
  }

  for (const path of worktreePaths()) {
    if (!inLengthScope(path) || !lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile()) continue
    const size = lines(readFileSync(join(root, path), 'utf8'))
    const cap = exemptions.get(path) as number | undefined
    if (size > (cap ?? max)) errors.push(`${path}: ${size} lines, over ${cap ?? max}; split the file`)
    if (cap !== undefined && size <= max)
      errors.push(`${ledger}: ${path} is at or below ${max}; remove its cap`)
    exemptions.delete(path)
  }
  for (const path of exemptions.keys())
    errors.push(`${ledger}: ${path} is not a current source file; remove its cap`)
  if (errors.length) {
    for (const error of errors) console.error(`check-file-length: ${error}`)
    process.exitCode = 1
  } else console.log(`check-file-length: clean (${max} lines)`)
} catch (error) {
  console.error(`check-file-length: ${(error as Error).message}`)
  process.exit(1)
}
