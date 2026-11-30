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
  return readFileSync(path)
}

// One `.npmrc` line as Bun's parser, a port of npm's `ini`, reads it: a quoted key is JSON-decoded, an
// unquoted key ends at the first `;` or `#` that a backslash does not escape, a key without `=` holds
// `true` and a key ending in `[]` holds an array.
function npmrcEntry(line: string) {
  const text = line.trim()
  if (!text || text[0] === ';' || text[0] === '#') return undefined
  const separator = text.indexOf('=')
  let key = (separator === -1 ? text : text.slice(0, separator)).trim()
  if (/^(?:".*"|'.*')$/s.test(key)) {
    const json = key[0] === "'" ? key.slice(1, -1) : key
    try {
      key = String(JSON.parse(json))
    } catch {
      key = json
    }
  } else {
    let unescaped = ''
    for (let i = 0; i < key.length && key[i] !== ';' && key[i] !== '#'; i++) {
      const next = key[i + 1]
      if (key[i] !== '\\' || next === undefined) unescaped += key[i]
      else unescaped += '\\;#$'.includes(next) ? key[++i] : `\\${key[++i]}`
    }
    key = unescaped.trim()
  }
  const array = key.length > 2 && key.endsWith('[]')
  return { key: array ? key.slice(0, -2) : key, array, valued: separator !== -1 }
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
  const npmrc = readConfig('.npmrc')
  // Bun decodes `.npmrc` as UTF-16LE after that byte order mark, and as UTF-8 otherwise.
  const utf16 = npmrc !== undefined && npmrc.length >= 3 && npmrc[0] === 0xff && npmrc[1] === 0xfe
  let topLevel = true
  for (const line of new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(npmrc).split(/\r?\n/)) {
    // Bun reads registries from top-level keys only. Keys after a section header stay out of the top level
    // until the next `[` line. Any other `[` line may put later keys back at the top level: Bun stays there
    // when its section headers so far named existing values, so such a line counts as top level here.
    if (line.startsWith('[')) topLevel = !/^\[[^\]]*\]\s*$/.test(line)
    const entry = npmrcEntry(line)
    if (!entry) continue
    const { key, array, valued } = entry
    // Bun installs from a top-level `registry` or `@scope:registry` string. Values are not classified:
    // Bun expands `${VAR}` in a value from the installing environment.
    const registry =
      topLevel &&
      valued &&
      !array &&
      (key === 'registry' || (key.startsWith('@') && key.endsWith(':registry')))
    if (npmCodeOptions.has(key.toLowerCase()) || registry) {
      throw new Error(`.npmrc declares unsupported npm option: ${key}`)
    }
  }
  // Run this check with `--config=/dev/null`: Bun executes a bunfig.toml preload before its entry script.
  const bunfig = readConfig('bunfig.toml')?.toString()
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
