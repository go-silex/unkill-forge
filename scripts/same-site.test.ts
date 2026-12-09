import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sameSiteOrigins } from '../src/same-site'

test('only shared reserved sites work without a compiled proof', () => {
  expect(sameSiteOrigins('https://read.example.com', 'https://manage.example.com')).toBe(true)
  expect(sameSiteOrigins('https://read.forge.example', 'https://manage.forge.example')).toBe(true)
  expect(sameSiteOrigins('https://read.forge.test', 'https://manage.forge.test')).toBe(true)
  expect(sameSiteOrigins('https://read.example', 'https://manage.example')).toBe(false)
  expect(sameSiteOrigins('https://read.forge.com', 'https://manage.forge.com')).toBe(false)
  expect(sameSiteOrigins('https://forge.example:444', 'https://forge.example:445')).toBe(false)
})

test('Wrangler compiles a proof bound to both exact runtime origins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-site-proof-'))
  try {
    const entry = join(dir, 'worker.ts')
    const output = join(dir, 'out')
    const config = join(dir, 'wrangler.json')
    const source = join(import.meta.dir, '../src/same-site.ts')
    const pair = ['https://read.fixture.co.uk', 'https://manage.fixture.co.uk']
    writeFileSync(
      entry,
      `import { sameSiteOrigins } from ${JSON.stringify(source)}; export default { fetch: () => new Response(JSON.stringify([sameSiteOrigins(${JSON.stringify(pair[0])}, ${JSON.stringify(pair[1])}), sameSiteOrigins('https://other.fixture.co.uk', ${JSON.stringify(pair[1])}), sameSiteOrigins(${JSON.stringify(pair[0])}, 'https://other.fixture.co.uk'), sameSiteOrigins('https://read.example.com', 'https://manage.example.com')])) }`,
    )
    writeFileSync(
      config,
      JSON.stringify({ name: 'site-proof', main: entry, compatibility_date: '2026-08-01' }),
    )
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }))
    const built = spawnSync(
      'node',
      [
        join(import.meta.dir, '../node_modules/wrangler/bin/wrangler.js'),
        'deploy',
        '--dry-run',
        '--config',
        config,
        '--outdir',
        output,
        '--define',
        `FORGE_SAME_SITE_PROOF:${JSON.stringify(JSON.stringify(pair))}`,
      ],
      { cwd: dir, encoding: 'utf8' },
    )
    expect(built.status, built.stderr).toBe(0)
    const bundle = join(output, readdirSync(output).find((name) => name.endsWith('.js')) ?? '')
    const runtime = spawnSync(
      'node',
      [
        '--input-type=module',
        '-e',
        `const worker = (await import(${JSON.stringify(`file://${bundle}`)})).default; console.log(await worker.fetch().text())`,
      ],
      { cwd: dir, encoding: 'utf8' },
    )
    expect(runtime.status, runtime.stderr).toBe(0)
    expect(JSON.parse(runtime.stdout)).toEqual([true, false, false, false])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
