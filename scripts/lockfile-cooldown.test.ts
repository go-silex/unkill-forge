import { expect, test } from 'bun:test'
import {
  type Allowlist,
  cooldownCandidates,
  evaluateCooldown,
  type Lockfile,
  parseLockfile,
  type Release,
  validateInstallInputs,
} from './lockfile-cooldown.ts'

const now = Date.UTC(2026, 10, 24)
const day = 86_400_000
const integrity = 'sha512-example'
const tarball = (version: string) => `https://registry.npmjs.org/example/-/example-${version}.tgz`
const entry = (version: string, metadata = {}): unknown[] => [`example@${version}`, '', metadata, integrity]
const path = 'example'
const base: Lockfile = { packages: { [path]: entry('1.2.3') } }

function check(
  version: string,
  age: number,
  {
    previous = base,
    allowlist = {},
    timestamp,
    locked = {},
    registry = {},
  }: {
    previous?: Lockfile
    allowlist?: Allowlist
    timestamp?: unknown
    locked?: Record<number, unknown>
    registry?: Partial<Release>
  } = {},
) {
  const current = entry(version)
  for (const [index, value] of Object.entries(locked)) current[Number(index)] = value
  const release = {
    published: (timestamp ?? now - age) as number,
    integrity,
    tarball: tarball(version),
    ...registry,
  }
  validateInstallInputs(false, allowlist, now)
  return evaluateCooldown(
    cooldownCandidates(previous, { packages: { [path]: current } }),
    now,
    new Map([[`example@${version}`, release]]),
    allowlist,
  )
}

test('a new dependency needs three full days; exact threshold passes', () => {
  const previous = { packages: {} }
  expect(check('9.0.0', 3 * day - 1, { previous })[0]?.ageMs).toBe(3 * day - 1)
  expect(check('9.0.0', 3 * day, { previous })).toEqual([])
})

test('minor changes wait three days while major changes wait seven', () => {
  expect(check('1.3.0', 4 * day)).toEqual([])
  expect(check('2.0.0-rc.1', 7 * day - 1)[0]?.requiredDays).toBe(7)
  expect(check('2.0.0', 7 * day)).toEqual([])
  expect(check('0.9.0', day)[0]?.requiredDays).toBe(7)
})

test('a dated reason allows exactly one package version but never overrides artifact checks', () => {
  const exception = { reason: 'Reviewed expedited upgrade', expires: '2026-11-25' }
  const allowlist = { 'example@2.0.0': exception }
  expect(check('2.0.0', 0, { allowlist })).toEqual([])
  expect(check('2.0.1', 0, { allowlist })).toHaveLength(1)
  expect(() => check('2.0.0', 0, { allowlist, locked: { 3: 'sha512-other' } })).toThrow(/integrity/)
  expect(() => validateInstallInputs(false, { 'example@2.0.0': { ...exception, reason: '' } }, now)).toThrow(
    /reason/,
  )
  expect(() => validateInstallInputs(false, { '1.2.3': exception }, now)).toThrow(/package@version/)
})

test('rejects missing, invalid and expired exceptions even without changed entries', () => {
  for (const expires of [undefined, '2026-02-31', '2026-11-24']) {
    const allowlist = { 'example@2.0.0': { reason: 'Reviewed', expires } }
    expect(() => validateInstallInputs(false, allowlist, now)).toThrow(/expires|expired/)
  }
})

test('rejects a binary bun.lockb before evaluating bun.lock changes', () => {
  expect(() => validateInstallInputs(true, {}, now)).toThrow(/bun\.lockb/)
})

test('checks that the locked registry and integrity identify the release aged by the gate', () => {
  expect(() => check('2.0.0', 8 * day, { locked: { 1: 'https://not-registry.example/' } })).toThrow(
    /canonical/,
  )
  expect(() => check('2.0.0', 8 * day, { registry: { tarball: 'https://not-registry.example/' } })).toThrow(
    /canonical/,
  )
  expect(() => check('2.0.0', 8 * day, { registry: { integrity: 'sha512-other' } })).toThrow(/integrity/)
  expect(() => check('2.0.0', 8 * day, { registry: { integrity: undefined } })).toThrow(/integrity/)
})

test('compares majors even after a dependency moves between install paths', () => {
  const candidates = cooldownCandidates(base, { packages: { 'parent/example': entry('2.0.0') } })
  const releases = new Map([
    ['example@2.0.0', { published: now - 4 * day, integrity, tarball: tarball('2.0.0') }],
  ])
  expect(evaluateCooldown(candidates, now, releases)[0]?.requiredDays).toBe(7)
})

test('ignores unchanged entries and removals; checks alias and metadata changes', () => {
  const alias = 'parent/local-alias'
  const original = { ...base.packages, removed: ['removed@1.0.0', '', {}, integrity] }
  const current: Lockfile['packages'] = {
    ...base.packages,
    [alias]: ['@scope/actual@1.0.0', '', {}, integrity],
  }
  const candidates = cooldownCandidates({ packages: original }, { packages: current })
  expect(candidates.map(({ name }) => name)).toEqual(['@scope/actual'])
  current[path] = entry('1.2.3', { os: 'linux' })
  expect(cooldownCandidates({ packages: original }, { packages: current })[0]?.name).toBe('example')
})

test('refuses entries that are not exact npm releases', () => {
  for (const id of [
    'example@github:owner/example#0123abc',
    'example@workspace:packages/example',
    'example',
  ]) {
    expect(() => cooldownCandidates(base, { packages: { [path]: [id, {}, 'tag'] } })).toThrow(/Cannot check/)
  }
})

test('reads only the bun.lock layout the guard knows', () => {
  const lock =
    '{ "lockfileVersion": 2, "workspaces": { "": {} }, "packages": { "example": ["example@1.2.3", "", {}, "x"], }, }'
  expect(parseLockfile(lock).packages.example?.[0]).toBe('example@1.2.3')
  expect(() => parseLockfile('{ "lockfileVersion": 3, "packages": {} }')).toThrow(/lockfileVersion 2/)
  expect(() => parseLockfile('{ "lockfileVersion": 2 }')).toThrow(/packages map/)
})

test('refuses lockfiles that Bun could read differently from the guard', () => {
  const lock = (packages: string, extra = '') =>
    `{ "lockfileVersion": 2, "workspaces": { "": {} },${extra} "packages": { ${packages} } }`
  const tuple = (version: string) => `["example@${version}", "", {}, "x"]`
  expect(() => parseLockfile(lock(`"example": ${tuple('1.2.3')}, "example": ${tuple('9.9.9')}`))).toThrow(
    /repeats the key "example"/,
  )
  expect(() =>
    parseLockfile(lock(`"exa\\u006dple": ${tuple('1.2.3')}, "example": ${tuple('9.9.9')}`)),
  ).toThrow(/repeats the key/)
  expect(() => parseLockfile(lock(`// note\n"example": ${tuple('1.2.3')}`))).toThrow(/comments/)
  expect(
    parseLockfile(lock(`"a": ["a@1.0.0", "", { "x": "/", "y": [{ "x": 1 }] }, "x"], "b": ${tuple('1.0.0')}`)),
  ).toBeDefined()
})

test('refuses workspace packages and dependency patches', () => {
  const packages = '"packages": {}'
  for (const workspaces of ['', '"workspaces": {},', '"workspaces": { "": {}, "packages/a": {} },']) {
    expect(() => parseLockfile(`{ "lockfileVersion": 2, ${workspaces} ${packages} }`)).toThrow(
      /root workspace/,
    )
  }
  expect(() =>
    parseLockfile(
      `{ "lockfileVersion": 2, "workspaces": { "": {} }, "patchedDependencies": { "example@1.2.3": "p.patch" }, ${packages} }`,
    ),
  ).toThrow(/patch dependencies/)
})

test('without a base bun.lock every entry needs seven days', () => {
  const candidates = cooldownCandidates(undefined, base)
  expect(candidates.map(({ requiredDays }) => requiredDays)).toEqual([7])
})

test('cannot clear missing or invalid registry timestamps', () => {
  for (const timestamp of [Number.NaN, Number.POSITIVE_INFINITY, 'yesterday']) {
    expect(() => check('2.0.0', 0, { timestamp })).toThrow(/publish time.*example@2.0.0/)
  }
  const candidates = cooldownCandidates(base, { packages: { [path]: entry('2.0.0') } })
  expect(() => evaluateCooldown(candidates, now, new Map())).toThrow(/publish time.*example@2.0.0/)
})
