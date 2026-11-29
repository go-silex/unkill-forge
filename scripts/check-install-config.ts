import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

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

function readConfig(name: string) {
  const path = join(root, name)
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return undefined
  if (!info.isFile()) throw new Error(`${name} must be a regular file`)
  return readFileSync(path, 'utf8')
}

function preloads(table: object, prefix = ''): string[] {
  return Object.entries(table).flatMap(([key, value]) => [
    ...(key === 'preload' ? [prefix + key] : []),
    ...(value && typeof value === 'object' && !Array.isArray(value)
      ? preloads(value, `${prefix}${key}.`)
      : []),
  ])
}

export function checkInstallConfig() {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const declared = lifecycle.filter((name) => Object.hasOwn(pkg.scripts ?? {}, name))
  if (declared.length)
    throw new Error(`package.json declares unsupported install scripts: ${declared.join(', ')}`)
  if (lstatSync(join(root, 'binding.gyp'), { throwIfNoEntry: false })) {
    throw new Error('binding.gyp can trigger an implicit install script')
  }
  for (const line of readConfig('.npmrc')?.split(/\r?\n/) ?? []) {
    const key = /^\s*([\w-]+)(?:\[\])?\s*(?:=|$)/.exec(line)?.[1]?.toLowerCase()
    if (key && npmCodeOptions.has(key)) throw new Error(`.npmrc declares unsupported npm option: ${key}`)
  }
  // Bun runs preload modules before every script and test it starts.
  const bunfig = readConfig('bunfig.toml')
  const declaredPreloads = bunfig === undefined ? [] : preloads(Bun.TOML.parse(bunfig))
  if (declaredPreloads.length) {
    throw new Error(`bunfig.toml declares unsupported Bun option: ${declaredPreloads.join(', ')}`)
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
