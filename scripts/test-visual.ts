import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

// Keep the Linux browser, system fonts and rendering libraries identical to CI.
// This is the amd64 manifest for playwright:v1.65.2-noble, matching @playwright/test.
const image =
  'mcr.microsoft.com/playwright@sha256:3f936b2fe433744e8e63bb238a2659b9eb1fdd201d7aa65e4c43f2a84726f97c'
const { values } = parseArgs({
  options: { update: { type: 'boolean' }, themes: { type: 'boolean' }, examples: { type: 'boolean' } },
})
if (Object.values(values).filter(Boolean).length > 1)
  throw new Error('Choose one of --update, --themes or --examples')
const root = resolve(import.meta.dir, '..')
const references = 'test/visual/references'
const results = 'test-results'
for (const dir of [references, results, 'node_modules/.vite', 'node_modules/.vite-temp']) {
  mkdirSync(resolve(root, dir), { recursive: true })
}
const security = execFileSync('docker', ['info', '--format', '{{json .SecurityOptions}}'], {
  encoding: 'utf8',
})
const user = security.includes('rootless') ? '0:0' : `${process.getuid?.()}:${process.getgid?.()}`
const run = Bun.spawnSync(
  [
    'docker',
    'run',
    '--rm',
    '--init',
    '--network=none',
    '--platform=linux/amd64',
    '--shm-size=512m',
    '--user',
    user,
    '-e',
    'HOME=/tmp',
    ...(values.themes ? ['-e', 'FORGE_VISUAL_THEMES=1'] : []),
    ...(values.examples ? ['-e', 'FORGE_EXAMPLES=1'] : []),
    '-w',
    '/work',
    '-v',
    `${root}:/work:ro`,
    '-v',
    `${root}/${results}:/work/${results}`,
    '--tmpfs',
    '/work/node_modules/.vite:mode=1777',
    '--tmpfs',
    '/work/node_modules/.vite-temp:mode=1777',
    ...(values.update ? ['-v', `${root}/${references}:/work/${references}`] : []),
    image,
    'node',
    'node_modules/@playwright/test/cli.js',
    'test',
    '-c',
    'test/visual/playwright.config.ts',
    ...(values.update ? ['--update-snapshots=changed'] : []),
  ],
  { stdout: 'inherit', stderr: 'inherit' },
)
process.exit(run.exitCode)
