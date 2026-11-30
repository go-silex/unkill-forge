import { afterEach, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const lock = '{"lockfileVersion":2,"workspaces":{"":{}},"packages":{}}'
const temporary: string[] = []
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true })
})

function makeRepo() {
  const cwd = mkdtempSync(join(tmpdir(), 'forge-cooldown-'))
  temporary.push(cwd)
  const env: Record<string, string | undefined> = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Forge test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Forge test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim()
  const localEnv = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
  for (const name of localEnv.trim().split('\n')) {
    delete env[name]
  }
  git('init', '--quiet')
  mkdirSync(join(cwd, 'scripts'))
  mkdirSync(join(cwd, 'config'))
  for (const file of ['check-lockfile-cooldown.ts', 'lockfile-cooldown.ts', 'strict-json.ts']) {
    copyFileSync(join(import.meta.dir, file), join(cwd, 'scripts', file))
  }
  writeFileSync(join(cwd, 'config/lockfile-cooldown-allowlist.json'), '{}')
  writeFileSync(join(cwd, 'bun.lock'), lock)
  // Track the copied scripts even if a host ignore file lists them: pre-push refuses untracked files.
  git('add', '--force', 'config', 'bun.lock', 'scripts')
  const base = git('commit-tree', git('write-tree'), '-m', 'fixture base')
  git('update-ref', 'HEAD', base)
  return {
    git,
    check: (...args: string[]) =>
      spawnSync(process.execPath, ['scripts/check-lockfile-cooldown.ts', '--base', base, ...args], {
        cwd,
        encoding: 'utf8',
        env,
      }),
    // Runs the pre-push gate as Git does when `ref` is pushed to a new remote ref of the same name.
    prePush: (ref: string) => {
      const oid = git('rev-parse', ref)
      const result = spawnSync(
        process.execPath,
        ['scripts/check-lockfile-cooldown.ts', '--base', base, '--pre-push'],
        { cwd, encoding: 'utf8', env, input: `${ref} ${oid} ${ref} ${'0'.repeat(40)}\n` },
      )
      return { oid, result }
    },
    link: (file: string) => {
      rmSync(join(cwd, file), { force: true })
      writeFileSync(join(cwd, 'lock.json'), lock)
      symlinkSync('lock.json', join(cwd, file))
      git('add', file)
      return git('commit-tree', git('write-tree'), '-p', base, '-m', 'fixture symlink')
    },
  }
}

for (const file of ['bun.lock', 'bun.lockb']) {
  test(`rejects a symlinked ${file} from the checkout and from Git`, () => {
    const { check, link } = makeRepo()
    const tip = link(file)
    for (const result of [check(), check('--head', tip)]) {
      expect(result.status, result.stdout || result.stderr).toBe(1)
      expect(result.stderr).toMatch(new RegExp(`${file} must be a regular file`))
    }
  })
}

test('pre-push accepts an annotated tag on HEAD', () => {
  const { git, prePush } = makeRepo()
  git('tag', '--no-sign', '--annotate', '--message', 'fixture tag', 'v1', 'HEAD')
  const { result } = prePush('refs/tags/v1')
  expect(result.status, result.stdout || result.stderr).toBe(0)
  expect(result.stdout).toContain('lockfile-cooldown: bun.lock unchanged')
})

test('pre-push refuses an annotated tag on another commit', () => {
  const { git, prePush } = makeRepo()
  const other = git('commit-tree', git('write-tree'), '-p', 'HEAD', '-m', 'fixture other')
  git('tag', '--no-sign', '--annotate', '--message', 'fixture tag', 'v2', other)
  const { oid, result } = prePush('refs/tags/v2')
  expect(result.status, result.stdout || result.stderr).toBe(1)
  expect(result.stderr).toContain(`pre-push checks cover HEAD only; refs/tags/v2 points to ${oid}`)
})
