import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: { empty: { type: 'boolean' }, gallery: { type: 'boolean' }, check: { type: 'boolean' } },
})
if (values.gallery && values.empty) throw new Error('Choose either --gallery or --empty')

const run = Bun.spawnSync(
  [
    'node',
    'node_modules/@playwright/test/cli.js',
    'test',
    '-c',
    'test/visual/playwright.config.ts',
    '--project=desktop',
    ...(values.check ? [] : ['--headed']),
  ],
  {
    env: {
      ...process.env,
      FORGE_DEMO: values.empty ? 'empty' : values.gallery ? 'gallery' : 'catalogue',
      FORGE_DEMO_INTERACTIVE: values.check ? '0' : '1',
    },
    stdout: 'inherit',
    stderr: 'inherit',
  },
)
process.exit(run.exitCode)
