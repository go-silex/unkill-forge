import { afterEach, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const temporary: string[] = []
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true })
})

function makeRepo(withMigrations = true) {
  const cwd = mkdtempSync(join(tmpdir(), 'forge-migrations-'))
  temporary.push(cwd)
  const env: Record<string, string | undefined> = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Forge test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Forge test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
  }
  const localEnv = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
  for (const name of localEnv.trim().split('\n')) delete env[name]
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim()
  git('init', '--quiet')
  const script = 'scripts/check-migrations.ts'
  mkdirSync(join(cwd, 'scripts'))
  copyFileSync(join(import.meta.dir, 'check-migrations.ts'), join(cwd, script))
  const migrations = join(cwd, 'migrations')
  mkdirSync(migrations)
  const write = (name: string, bytes = 'SELECT 1;\n') => writeFileSync(join(migrations, name), bytes)
  const commit = (...parents: string[]) => {
    git('add', '--all', '--force', '.')
    return git('commit-tree', git('write-tree'), ...parents.flatMap((oid) => ['-p', oid]), '-m', 'fixture')
  }
  if (withMigrations) {
    write('0001_init.sql')
    write('0002_next.sql')
  }
  const base = commit()
  git('update-ref', 'HEAD', base)
  const check = (status: number, message: string, rev = base) => {
    const result = spawnSync(process.execPath, [script, '--base', rev], { cwd, encoding: 'utf8', env })
    expect(result.status, result.stderr || result.stdout).toBe(status)
    expect(status === 0 ? result.stdout : result.stderr).toContain(`check-migrations: ${message}`)
  }
  return { base, check, commit, git, migrations, write }
}

test('accepts unchanged migrations', () => {
  makeRepo().check(0, 'clean (2 migrations, 0 new)')
})

test.each([[1], [2]])('accepts appending %i consecutive migration(s) from the worktree', (count) => {
  const { check, write } = makeRepo()
  write('0003_append.sql')
  if (count === 2) write('0004_append.sql')
  check(0, `clean (${2 + count} migrations, ${count} new)`)
})

test('starts at 0001 when the base has no migrations', () => {
  const { check, write } = makeRepo(false)
  write('0001_init.sql')
  check(0, 'clean (1 migrations, 1 new)')
})

test('rejects even a line-ending change to a trusted migration', () => {
  const { check, write } = makeRepo()
  write('0001_init.sql', 'SELECT 1;\r\n')
  check(1, 'migrations/0001_init.sql changed; add a new migration instead')
})

test('rejects deleting a migration', () => {
  const { check, migrations } = makeRepo()
  rmSync(join(migrations, '0001_init.sql'))
  check(1, 'migrations/0001_init.sql removed or renamed')
})

test('rejects renaming a trusted migration to the next number', () => {
  const { check, migrations } = makeRepo()
  renameSync(join(migrations, '0002_next.sql'), join(migrations, '0003_rename.sql'))
  check(1, 'migrations/0002_next.sql removed or renamed')
})

test.each(['0001_precedes.sql', '0002_duplicates.sql', '0004_skips.sql'])(
  'rejects out-of-sequence migration %s',
  (name) => {
    const { check, write } = makeRepo()
    write(name)
    check(1, `migrations/${name} is out of sequence; expected 0003`)
  },
)

test('rejects two new migrations with the same number', () => {
  const { check, write } = makeRepo()
  write('0003_a.sql')
  write('0003_b.sql')
  check(1, 'migrations/0003_b.sql is out of sequence; expected 0004')
})

test('rejects malformed names', () => {
  const { check, write } = makeRepo()
  write('0003_Mixed-case.sql')
  check(1, 'migrations/0003_Mixed-case.sql must be named NNNN_description.sql')
})

test.each(['symlink', 'directory'])('rejects a %s under migrations/', (kind) => {
  const { check, migrations } = makeRepo()
  const path = join(migrations, '0003_append.sql')
  if (kind === 'symlink') symlinkSync('0001_init.sql', path)
  else mkdirSync(path)
  check(1, 'migrations/0003_append.sql must be a regular file')
})

test('accepts a branch behind the base that keeps its existing migrations', () => {
  const { base, check, commit, migrations, write } = makeRepo()
  write('0003_upstream.sql')
  const upstream = commit(base)
  rmSync(join(migrations, '0003_upstream.sql'))
  check(0, 'clean (2 migrations, 0 new)', upstream)
})

test('requires the next base number even when the branch is behind', () => {
  const { base, check, commit, git, migrations, write } = makeRepo()
  write('0003_upstream.sql')
  const upstream = commit(base)
  rmSync(join(migrations, '0003_upstream.sql'))
  write('0003_branch.sql')
  git('update-ref', 'HEAD', commit(base))
  check(1, 'migrations/0003_branch.sql is out of sequence; expected 0004', upstream)
})

test('rejects a migration edit merged into the default branch', () => {
  const { base, check, commit, git, write } = makeRepo()
  write('0001_init.sql', 'SELECT 2;\n')
  git('update-ref', 'HEAD', commit(base, commit(base)))
  check(1, 'migrations/0001_init.sql changed; add a new migration instead')
})

test('accepts a migration append merged into the default branch', () => {
  const { base, check, commit, git, write } = makeRepo()
  write('0003_append.sql')
  git('update-ref', 'HEAD', commit(base, commit(base)))
  check(0, 'clean (3 migrations, 1 new)')
})

test('fails closed when the base revision cannot be resolved', () => {
  makeRepo().check(1, 'Command failed: git rev-parse', 'no-such-ref')
})
