import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

const source = join(import.meta.dir, '../src/reading-room/browser')
const destination = join(import.meta.dir, '../src/reading-room/generated/inline-scripts.json')
const names = ['audience', 'guest', 'panel', 'presenter', 'room'] as const
const [flag, ...extra] = process.argv.slice(2)
if ((flag !== undefined && flag !== '--check') || extra.length)
  throw new Error('Usage: bun scripts/build-reading-room.ts [--check]')

const { outputs } = await Bun.build({
  entrypoints: names.map((name) => join(source, `${name}.ts`)),
  root: source,
  target: 'browser',
  format: 'iife',
  splitting: false,
  sourcemap: 'none',
  naming: '[name].js',
  env: 'disable',
  minify: { whitespace: true },
})
if (outputs.length !== names.length || outputs.some((output) => output.kind !== 'entry-point')) {
  throw new Error('Expected exactly one self-contained bundle per reading-room entry')
}
const scripts: Record<string, { code: string; hash: string }> = {}
for (const name of names) {
  const output = outputs.find((file) => basename(file.path) === `${name}.js`)
  if (!output) throw new Error(`Missing reading-room script: ${name}`)
  const code = await output.text()
  // Inline script data must reach the JS parser unchanged. Reject HTML script escape states
  // and characters the HTML parser normalizes rather than hashing different bytes from the page.
  if (/<\/script|<!--/i.test(code) || code.includes('\r') || code.includes('\0')) {
    throw new Error(`Unsafe inline script output: ${name}`)
  }
  scripts[name] = { code, hash: `'sha256-${createHash('sha256').update(code).digest('base64')}'` }
}
const json = `${JSON.stringify(scripts, null, 2)}\n`

if (flag === '--check') {
  const current = await readFile(destination, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (current !== json) {
    console.error('Reading-room bundles are missing or stale. Run bun run build:reading-room.')
    process.exitCode = 1
  }
} else {
  await mkdir(dirname(destination), { recursive: true })
  await writeFile(destination, json)
}
