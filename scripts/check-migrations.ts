// Migrations on the base are append-only because Wrangler records applied migrations by name.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const root = join(import.meta.dir, '..')
const migrations = 'migrations'
const prefix = `${migrations}/`
const namePattern = /^(\d{4})_[a-z0-9_]+\.sql$/
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' })

function migrationEntries(rev: string) {
  const tree = git(
    'ls-tree',
    '-rtz',
    '--format=%(objectmode) %(objectname)%x09%(path)',
    rev,
    '--',
    migrations,
  )
  const entries = new Map<string, { mode: string; oid: string }>()
  for (const entry of tree.split('\0')) {
    if (!entry) continue
    const tab = entry.indexOf('\t')
    const path = entry.slice(tab + 1)
    const mode = entry.slice(0, 6)
    if (path === migrations) {
      if (mode !== '040000') throw new Error(`${migrations} must be a directory in ${rev}`)
      continue
    }
    entries.set(path.slice(prefix.length), { mode, oid: entry.slice(7, tab) })
  }
  return entries
}

try {
  const { values } = parseArgs({ options: { base: { type: 'string' }, strict: { type: 'boolean' } } })
  const base = git(
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${values.base ?? 'origin/main'}^{commit}`,
  ).trim()
  const trusted = migrationEntries(base)
  const required = values.strict ? trusted : migrationEntries(git('merge-base', base, 'HEAD').trim())
  const current = migrationEntries('HEAD')
  const errors: string[] = []
  const newFiles: { name: string; number: number }[] = []

  let last = 0
  for (const name of trusted.keys()) {
    const number = /^\d{4}(?=_)/.exec(name)
    if (number) last = Math.max(last, Number(number[0]))
    if (!current.has(name) && required.has(name)) errors.push(`${prefix}${name} removed or renamed`)
  }

  for (const [name, { mode, oid }] of current) {
    const path = `${prefix}${name}`
    if (name.includes('/') || (mode !== '100644' && mode !== '100755')) {
      errors.push(`${path} must be a regular file directly under ${prefix}`)
      continue
    }
    const previous = trusted.get(name)
    if (previous) {
      if (oid !== previous.oid) errors.push(`${path} changed; add a new migration instead`)
      continue
    }
    const match = namePattern.exec(name)
    if (match) newFiles.push({ name, number: Number(match[1]) })
    else errors.push(`${path} must be named NNNN_description.sql (lowercase letters, digits or underscores)`)
  }

  newFiles.sort((a, b) => a.number - b.number)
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
