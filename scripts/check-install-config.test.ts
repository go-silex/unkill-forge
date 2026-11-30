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
function check(files: Record<string, string | Uint8Array>) {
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

const url = 'https://registry.example.invalid/'
const manifest = (scripts: Record<string, string>) =>
  JSON.stringify({ name: 'fixture', private: true, scripts })

test('accepts a package.json with ordinary scripts and no binding.gyp', () => {
  const result = check({ 'package.json': manifest({ test: 'vitest run', deploy: 'bun scripts/deploy.ts' }) })
  expect(result.status, result.stdout || result.stderr).toBe(0)
})

test.each([
  'preinstall',
  'install',
  'postinstall',
  'prepublish',
  'preprepare',
  'prepare',
  'postprepare',
  'dependencies',
])('refuses a package.json %s script', (name) => {
  const result = check({ 'package.json': manifest({ [name]: 'node hook.js' }) })
  expect(result.status, result.stdout || result.stderr).toBe(1)
  expect(result.stderr).toContain(`package.json declares unsupported install scripts: ${name}\n`)
})

test('refuses a root binding.gyp', () => {
  const result = check({ 'binding.gyp': '{"targets":[]}\n' })
  expect(result.status, result.stdout || result.stderr).toBe(1)
  expect(result.stderr).toContain('binding.gyp can trigger an implicit install script\n')
})

test.each([
  ['a registry', `save-exact=true\nregistry=${url}\n`, 'registry'],
  ['a scoped registry', `  @scope:registry = ${url}\n`, '@scope:registry'],
  ['a quoted key', `"registry"=${url}\n`, 'registry'],
  ['a single-quoted key', `'@scope:registry'=${url}\n`, '@scope:registry'],
  ['a key followed by a comment', `registry ;comment=${url}\n`, 'registry'],
  [
    'a UTF-16LE file',
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`registry=${url}\r\n`, 'utf16le')]),
    'registry',
  ],
  // A `[` line that is not a section header counts as top level again.
  ['a key after a malformed `[` line', `[section]\n[\nregistry=${url}\n`, 'registry'],
  ['a key after a key line that starts with `[`', `[section]\n[x] y=z\nregistry=${url}\n`, 'registry'],
  ['an npm code option in another letter case', '"Node-Options"=--require=./hook.js\n', 'Node-Options'],
])('refuses %s in .npmrc', (_, npmrc, key) => {
  const result = check({ '.npmrc': npmrc })
  expect(result.status, result.stdout || result.stderr).toBe(1)
  expect(result.stderr).toContain(`.npmrc declares unsupported npm option: ${key}\n`)
})

// Bun keeps the default registry for each of these.
test.each([
  ['comments', `; registry=${url}\n# @scope:registry=${url}\n`],
  ['credentials and other options', '//registry.npmjs.org/:_authToken=fixture-token\ncafile=./ca.pem\n'],
  ['a key in another letter case', `REGISTRY=${url}\n`],
  ['a key without a value', 'registry\n'],
  ['an array', `registry[]=${url}\n`],
  ['a key in a section after a UTF-8 byte order mark', `\uFEFF[section]\nregistry=${url}\n`],
])('accepts %s in .npmrc', (_, npmrc) => {
  const result = check({ '.npmrc': npmrc })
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
