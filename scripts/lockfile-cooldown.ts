import { isDeepStrictEqual } from 'node:util'

const dayMs = 86_400_000
const npmName = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[\w.-]+)?(?:\+[\w.-]+)?$/

/** A `bun.lock` package tuple: `[name@version, registry, metadata, integrity]` for npm packages. */
type LockEntry = readonly unknown[]
export interface Lockfile {
  packages: Record<string, LockEntry>
}
export interface Release {
  published: number
  integrity?: unknown
  tarball?: unknown
}
export interface Candidate {
  path: string
  name: string
  version: string
  requiredDays: number
  registry: unknown
  integrity: unknown
}
export type Allowlist = Record<string, { reason?: unknown; expires?: unknown }>

export const packageVersion = ({ name, version }: { name: string; version: string }) => `${name}@${version}`

function identity(entry: LockEntry | undefined): { name?: string; version?: string } {
  const id = Array.isArray(entry) && typeof entry[0] === 'string' ? entry[0] : ''
  const separator = id.lastIndexOf('@')
  return separator > 0 ? { name: id.slice(0, separator), version: id.slice(separator + 1) } : {}
}

/**
 * Rejects comments and repeated object keys: `Bun.JSONC.parse` keeps the last duplicate while
 * Bun's installer reads the first, so the guard could clear a different map from the one installed.
 */
function assertUnambiguousJson(text: string) {
  const scopes: (Set<string> | undefined)[] = []
  let expectKey = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === '"') {
      let end = index + 1
      while (text[end] !== '"') {
        if (end >= text.length) throw new Error('bun.lock has an unterminated string')
        end += text[end] === '\\' ? 2 : 1
      }
      const keys = scopes.at(-1)
      if (keys && expectKey) {
        const key = JSON.parse(text.slice(index, end + 1)) as string
        if (keys.has(key)) throw new Error(`bun.lock repeats the key ${JSON.stringify(key)}`)
        keys.add(key)
        expectKey = false
      }
      index = end
    } else if (char === '{') {
      scopes.push(new Set())
      expectKey = true
    } else if (char === '[') scopes.push(undefined)
    else if (char === '}' || char === ']') scopes.pop()
    else if (char === ',') expectKey = scopes.at(-1) !== undefined
    else if (char === '/') throw new Error('bun.lock must not contain comments')
  }
}

export function parseLockfile(text: string): Lockfile {
  assertUnambiguousJson(text)
  const lock = Bun.JSONC.parse(text) as Record<string, unknown> | null
  // The guard reads the tuple layout of this version; review it before accepting another.
  if (lock?.lockfileVersion !== 2) throw new Error('Expected a bun.lock with lockfileVersion 2')
  if (!lock.packages || typeof lock.packages !== 'object' || Array.isArray(lock.packages)) {
    throw new Error('Expected a bun.lock with a packages map')
  }
  // Workspace packages and dependency patches install code that no registry release identifies.
  const workspaces = lock.workspaces
  if (
    !workspaces ||
    typeof workspaces !== 'object' ||
    Object.keys(workspaces).length !== 1 ||
    !Object.hasOwn(workspaces, '')
  ) {
    throw new Error('Expected a bun.lock with the root workspace only')
  }
  if (Object.hasOwn(lock, 'patchedDependencies')) throw new Error('bun.lock must not patch dependencies')
  return { packages: lock.packages as Record<string, LockEntry> }
}

export function validateInstallInputs(hasBinaryLockfile: boolean, allowlist: unknown, now: number) {
  if (hasBinaryLockfile) throw new Error('bun.lockb can override bun.lock; remove it')
  if (!allowlist || typeof allowlist !== 'object' || Array.isArray(allowlist)) {
    throw new Error('The cooldown allowlist must map package@version to a reason and expiry')
  }
  for (const [key, exception] of Object.entries(allowlist as Allowlist)) {
    const separator = key.lastIndexOf('@')
    if (separator <= 0 || !npmName.test(key.slice(0, separator)) || !semver.test(key.slice(separator + 1))) {
      throw new Error(`Invalid cooldown allowlist entry: ${key}; expected package@version`)
    }
    if (typeof exception?.reason !== 'string' || !exception.reason.trim()) {
      throw new Error(`Missing cooldown reason for ${key}`)
    }
    const expires = exception.expires
    const expiry = typeof expires === 'string' ? Date.parse(expires) : Number.NaN
    if (
      typeof expires !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(expires) ||
      !Number.isFinite(expiry) ||
      new Date(expiry).toISOString().slice(0, 10) !== expires
    ) {
      throw new Error(`${key}: cooldown exception expires must be a valid UTC date (YYYY-MM-DD)`)
    }
    if (now >= expiry) throw new Error(`${key}: cooldown exception expired on ${expires} UTC`)
  }
}

/** Without a base `bun.lock` (before the move to Bun) there is no major history: every entry needs seven days. */
export function cooldownCandidates(base: Lockfile | undefined, current: Lockfile): Candidate[] {
  const baseMajors = new Map<string, Set<string>>()
  for (const entry of Object.values(base?.packages ?? {})) {
    const { name, version } = identity(entry)
    const major = semver.exec(version ?? '')?.[1]
    if (name === undefined || major === undefined) continue
    if (!baseMajors.has(name)) baseMajors.set(name, new Set())
    baseMajors.get(name)?.add(major)
  }

  const candidates: Candidate[] = []
  for (const [path, entry] of Object.entries(current.packages)) {
    const previous = base?.packages[path]
    if (isDeepStrictEqual(entry, previous)) continue
    const { name, version } = identity(entry)
    const major = semver.exec(version ?? '')?.[1]
    if (name === undefined || version === undefined || !npmName.test(name) || major === undefined) {
      throw new Error(`Cannot check ${path}: expected an npm package name and exact semver version`)
    }
    const old = identity(previous)
    const oldMajor = old.name === name ? semver.exec(old.version ?? '')?.[1] : undefined
    const knownMajors = baseMajors.get(name)
    const majorChanged = oldMajor !== undefined ? oldMajor !== major : knownMajors && !knownMajors.has(major)
    candidates.push({
      path,
      name,
      version,
      requiredDays: base === undefined || majorChanged ? 7 : 3,
      registry: entry[1],
      integrity: entry[3],
    })
  }
  return candidates
}

export function evaluateCooldown(
  candidates: Candidate[],
  now: number,
  releases: Map<string, Release>,
  allowlist: Allowlist = {},
) {
  return candidates.flatMap((candidate) => {
    const key = packageVersion(candidate)
    const { name, version, registry, integrity } = candidate
    const release = releases.get(key)
    if (!release || !Number.isFinite(release.published)) {
      throw new Error(`Missing or invalid npm registry publish time for ${key}`)
    }
    // Bun records an empty registry for packages resolved from the default npm registry.
    const tarball = `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz`
    if (registry !== '' || release.tarball !== tarball) {
      throw new Error(`${key} (${candidate.path}): expected canonical npm registry tarball ${tarball}`)
    }
    if (typeof release.integrity !== 'string' || !release.integrity || integrity !== release.integrity) {
      throw new Error(`${key} (${candidate.path}): lockfile integrity must match npm registry dist.integrity`)
    }
    if (Object.hasOwn(allowlist, key)) return []
    const ageMs = now - release.published
    return ageMs < candidate.requiredDays * dayMs ? [{ ...candidate, ageMs }] : []
  })
}
