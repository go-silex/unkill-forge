import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { assertUnambiguousJson } from './strict-json.ts'

const root = join(import.meta.dir, '..')
// Root scripts that Bun or npm can run during an install.
const lifecycle = [
  'preinstall',
  'install',
  'postinstall',
  'prepublish',
  'preprepare',
  'prepare',
  'postprepare',
  'dependencies',
]
// npm can still run package scripts; these options make it load or run code.
const npmCodeOptions = new Set(['node-options', 'script-shell', 'onload-script'])
// The only Bun configuration accepted. Without it Bun's installer reads BUN_CONFIG_* settings from a
// checkout .env and installs missing packages; other options can load code (`preload`,
// `install.security.scanner`) or change where packages come from.
const bunConfig = { env: false, install: { auto: 'disable' } }
// Bun installs workspace packages and applies dependency patches outside the checked registry releases.
const packageFields = ['workspaces', 'patchedDependencies']

function readConfig(name: string) {
  const path = join(root, name)
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return undefined
  if (!info.isFile()) throw new Error(`${name} must be a regular file`)
  return readFileSync(path, 'utf8')
}

export function checkInstallConfig() {
  const manifest = readFileSync(join(root, 'package.json'), 'utf8')
  assertUnambiguousJson(manifest, 'package.json')
  const pkg = JSON.parse(manifest)
  const declared = lifecycle.filter((name) => Object.hasOwn(pkg.scripts ?? {}, name))
  if (declared.length)
    throw new Error(`package.json declares unsupported install scripts: ${declared.join(', ')}`)
  const fields = packageFields.filter((name) => Object.hasOwn(pkg, name))
  if (fields.length) throw new Error(`package.json declares unsupported fields: ${fields.join(', ')}`)
  if (lstatSync(join(root, 'binding.gyp'), { throwIfNoEntry: false })) {
    throw new Error('binding.gyp can trigger an implicit install script')
  }
  for (const line of readConfig('.npmrc')?.split(/\r?\n/) ?? []) {
    const key = /^\s*([\w-]+)(?:\[\])?\s*(?:=|$)/.exec(line)?.[1]?.toLowerCase()
    if (key && npmCodeOptions.has(key)) throw new Error(`.npmrc declares unsupported npm option: ${key}`)
  }
  // Run this check with `--config=/dev/null`: Bun executes a bunfig.toml preload before its entry script.
  const bunfig = readConfig('bunfig.toml')
  if (bunfig === undefined || !isDeepStrictEqual(Bun.TOML.parse(bunfig), bunConfig)) {
    throw new Error('bunfig.toml must set exactly env = false and [install] auto = "disable"')
  }
}

if (import.meta.main) {
  try {
    checkInstallConfig()
  } catch (error) {
    console.error(`check-install-config: ${(error as Error).message}`)
    process.exitCode = 1
  }
}
