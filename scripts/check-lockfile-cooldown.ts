import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  type Candidate,
  cooldownCandidates,
  evaluateCooldown,
  packageVersion,
  parseLockfile,
  type Release,
  validateInstallInputs,
} from './lockfile-cooldown.ts'

const root = join(import.meta.dir, '..')
const lockfile = 'bun.lock'
const binaryLockfile = 'bun.lockb'
const exceptions = 'config/lockfile-cooldown-allowlist.json'
const dayMs = 86_400_000

function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' })
}

// The commit a pushed object names: an annotated tag names a tag object, not the commit it tags.
function commitOf(oid: string) {
  try {
    return git('rev-parse', '--verify', '--quiet', `${oid}^{commit}`).trim()
  } catch {
    return undefined
  }
}

function read(path: string, ref?: string) {
  return ref ? git('show', `${ref}:${path}`) : readFileSync(join(root, path), 'utf8')
}

function regularFileExists(path: string, ref?: string) {
  if (ref) {
    const mode = git('ls-tree', '--format=%(objectmode)', ref, '--', path).trim()
    if (!mode) return false
    if (mode === '100644' || mode === '100755') return true
  } else {
    const info = lstatSync(join(root, path), { throwIfNoEntry: false })
    if (!info) return false
    if (info.isFile()) return true
  }
  throw new Error(`${path} must be a regular file${ref ? ` at ${ref}` : ''}`)
}

function readLockfile(ref?: string) {
  if (!regularFileExists(lockfile, ref)) throw new Error(`${lockfile} is missing${ref ? ` at ${ref}` : ''}`)
  return read(lockfile, ref)
}

async function loadReleases(candidates: Candidate[]) {
  const packages = new Map<string, Set<string>>()
  for (const { name, version } of candidates) {
    if (!packages.has(name)) packages.set(name, new Set())
    packages.get(name)?.add(version)
  }
  const releases = new Map<string, Release>()
  const entries = packages.entries()
  await Promise.all(
    Array.from({ length: Math.min(packages.size, 8) }, async () => {
      for (const [name, versions] of entries) {
        try {
          const url = `https://registry.npmjs.org/${encodeURIComponent(name)}`
          const response = await fetch(url, { signal: AbortSignal.timeout(20_000) })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const { time, versions: metadata } = (await response.json()) as {
            time?: Record<string, string>
            versions?: Record<string, { dist?: { integrity?: unknown; tarball?: unknown } }>
          }
          for (const version of versions) {
            const dist = metadata?.[version]?.dist
            releases.set(packageVersion({ name, version }), {
              published: Date.parse(time?.[version] ?? ''),
              integrity: dist?.integrity,
              tarball: dist?.tarball,
            })
          }
        } catch (error) {
          throw new Error(
            `npm registry lookup failed for ${name} (${[...versions].join(', ')}): ${(error as Error).message}`,
          )
        }
      }
    }),
  )
  return releases
}

async function check(base: string, tip?: string) {
  const now = Date.now()
  const hasBinaryLockfile = regularFileExists(binaryLockfile, tip)
  const allowlist = JSON.parse(read(exceptions, tip))
  validateInstallInputs(hasBinaryLockfile, allowlist, now)
  const mergeBase = git('merge-base', base, tip ?? 'HEAD').trim()
  const after = readLockfile(tip)
  // A merge base from before the move to Bun has no bun.lock: every entry is new and needs seven days.
  const before = regularFileExists(lockfile, mergeBase) ? read(lockfile, mergeBase) : undefined
  if (before === after) {
    console.log(`lockfile-cooldown: ${lockfile} unchanged`)
    return
  }
  const candidates = cooldownCandidates(
    before === undefined ? undefined : parseLockfile(before),
    parseLockfile(after),
  )
  const releases = await loadReleases(candidates)
  const offenders = evaluateCooldown(candidates, now, releases, allowlist)
  if (!offenders.length) {
    console.log(`lockfile-cooldown: ${candidates.length} package entries cleared`)
    return
  }
  for (const offender of offenders) {
    const age = (offender.ageMs / dayMs).toFixed(3)
    console.error(
      `${packageVersion(offender)}: age ${age} days; requires ${offender.requiredDays} days (${offender.path})`,
    )
  }
  console.error(
    `lockfile-cooldown: wait for the cooldown or document a deliberate exception in ${exceptions}`,
  )
  process.exitCode = 1
}

try {
  const { values } = parseArgs({
    options: { base: { type: 'string' }, head: { type: 'string' }, 'pre-push': { type: 'boolean' } },
  })
  const base = values.base ?? process.env.COOLDOWN_BASE ?? 'origin/main'
  if (values['pre-push']) {
    const head = git('rev-parse', 'HEAD').trim()
    if (git('status', '--porcelain', '--untracked-files=normal')) {
      throw new Error('pre-push checks require a clean worktree; commit or stash local changes first')
    }
    const updates = (await Bun.stdin.text()).trim()
    for (const line of updates ? updates.split('\n') : []) {
      const [, oid = '', remoteRef, previous = ''] = line.trim().split(/\s+/)
      if (/^0+$/.test(oid)) continue
      if (commitOf(oid) !== head)
        throw new Error(`pre-push checks cover HEAD only; ${remoteRef} points to ${oid}`)
      const defaultRef = `refs/heads/${process.env.COOLDOWN_DEFAULT_BRANCH ?? 'main'}`
      const pushBase = remoteRef === defaultRef ? (/^0+$/.test(previous) ? `${head}^1` : previous) : base
      await check(pushBase, head)
    }
  } else {
    await check(base, values.head)
  }
} catch (error) {
  console.error(`lockfile-cooldown: ${(error as Error).message}`)
  process.exit(1)
}
