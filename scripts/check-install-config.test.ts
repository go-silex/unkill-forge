import { afterEach, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const bunfig = 'env = false\n\n[install]\nauto = "disable"\n'
const temporary: string[] = []
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true })
})

// Runs the check as CI does, on a checkout holding the accepted configuration plus `files`.
function check(files: Record<string, string>) {
  const cwd = mkdtempSync(join(tmpdir(), 'forge-install-config-'))
  temporary.push(cwd)
  mkdirSync(join(cwd, 'scripts'))
  for (const file of ['check-install-config.ts', 'strict-json.ts']) {
    copyFileSync(join(import.meta.dir, file), join(cwd, 'scripts', file))
  }
  writeFileSync(join(cwd, 'package.json'), '{"name":"fixture","private":true}')
  writeFileSync(join(cwd, 'bunfig.toml'), bunfig)
  for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text)
  return spawnSync(
    process.execPath,
    ['--no-env-file', '--config=/dev/null', 'scripts/check-install-config.ts'],
    { cwd, encoding: 'utf8' },
  )
}

test.each([
  ['registry=https://registry.example.invalid/', 'registry'],
  ['  @scope:registry = https://registry.example.invalid/', '@scope:registry'],
  ['"registry"=https://registry.example.invalid/', 'registry'],
  ["'@Scope:Registry'=https://registry.example.invalid/", '@scope:registry'],
  ['registry ;comment=https://registry.example.invalid/', 'registry'],
  ['"node-options"=--require=./hook.js', 'node-options'],
])('refuses the .npmrc line %p', (line, key) => {
  const result = check({ '.npmrc': `save-exact=true\n${line}\n` })
  expect(result.status, result.stdout || result.stderr).toBe(1)
  expect(result.stderr).toContain(`.npmrc declares unsupported npm option: ${key}\n`)
})

test('accepts .npmrc comments and options that keep the default registry', () => {
  const npmrc = [
    '; registry=https://registry.example.invalid/',
    '# @scope:registry=https://registry.example.invalid/',
    '//registry.npmjs.org/:_authToken=fixture-token',
    'cafile=./ca.pem',
    'save-exact=true',
  ]
  const result = check({ '.npmrc': `${npmrc.join('\n')}\n` })
  expect(result.status, result.stdout || result.stderr).toBe(0)
})

test.each([
  'registry = "https://registry.example.invalid/"',
  '[install.scopes]\nscope = "https://registry.example.invalid/"',
])('refuses a registry in bunfig.toml: %p', (lines) => {
  const result = check({ 'bunfig.toml': `${bunfig}${lines}\n` })
  expect(result.status, result.stdout || result.stderr).toBe(1)
  expect(result.stderr).toContain('bunfig.toml must set exactly env = false')
})
