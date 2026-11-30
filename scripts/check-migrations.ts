// Migrations on the base are append-only because Wrangler records applied migrations by name.
import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const root = join(import.meta.dir, '..')
const migrations = 'migrations'
const prefix = `${migrations}/`
const namePattern = /^(\d{4})_[a-z0-9_]+\.sql$/
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' })

function migrationBlobs(rev: string) {
  const tree = git('ls-tree', '-rz', '--format=%(objectname)%x09%(path)', rev, '--', prefix)
  const blobs = new Map<string, string>()
  for (const entry of tree.split('\0')) {
    if (!entry) continue
    const tab = entry.indexOf('\t')
    blobs.set(entry.slice(tab + 1 + prefix.length), entry.slice(0, tab))
  }
  return blobs
}

try {
  const { values } = parseArgs({ options: { base: { type: 'string' } } })
  const base = git(
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${values.base ?? 'origin/main'}^{commit}`,
  ).trim()
  const trusted = migrationBlobs(base)
  const forked = migrationBlobs(git('merge-base', base, 'HEAD').trim())
  const errors: string[] = []
  const dir = join(root, migrations)
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (stat && !stat.isDirectory()) throw new Error(`${migrations} must be a directory`)
  // Padded migration numbers sort numerically in filename order.
  const current = new Set(stat ? readdirSync(dir).sort() : [])
  const newFiles: { name: string; number: number }[] = []

  let last = 0
  for (const name of trusted.keys()) {
    const number = /^\d{4}(?=_)/.exec(name)
    if (number) last = Math.max(last, Number(number[0]))
    if (!current.has(name) && forked.has(name)) errors.push(`${prefix}${name} removed or renamed`)
  }

  for (const name of current) {
    const path = `${prefix}${name}`
    if (!lstatSync(join(root, path)).isFile()) {
      errors.push(`${path} must be a regular file`)
      continue
    }
    const blob = trusted.get(name)
    if (blob !== undefined) {
      if (git('hash-object', '--no-filters', '--', path).trim() !== blob) {
        errors.push(`${path} changed; add a new migration instead`)
      }
      continue
    }
    const match = namePattern.exec(name)
    if (match) newFiles.push({ name, number: Number(match[1]) })
    else errors.push(`${path} must be named NNNN_description.sql (lowercase letters, digits or underscores)`)
  }

  for (const [index, { name, number }] of newFiles.entries()) {
    const expected = last + index + 1
    if (number !== expected) {
      errors.push(`${prefix}${name} is out of sequence; expected ${String(expected).padStart(4, '0')}`)
    }
  }

  if (errors.length) {
    for (const error of errors) console.error(`check-migrations: ${error}`)
    process.exitCode = 1
  } else console.log(`check-migrations: clean (${current.size} migrations, ${newFiles.length} new)`)
} catch (error) {
  for (const line of (error as Error).message.trimEnd().split('\n'))
    console.error(`check-migrations: ${line}`)
  process.exitCode = 1
}
