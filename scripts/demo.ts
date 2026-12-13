import { parseArgs } from 'node:util'

import { showcaseThemes } from '../test/visual/protocol'

const { values } = parseArgs({
  options: {
    empty: { type: 'boolean' },
    gallery: { type: 'boolean' },
    showcase: { type: 'boolean' },
    theme: { type: 'string' },
    check: { type: 'boolean' },
  },
})
if (values.gallery && values.empty) throw new Error('Choose either --gallery or --empty')
if (values.showcase && (values.gallery || values.empty))
  throw new Error('Use --gallery and --empty with demo only')
if (
  values.theme !== undefined &&
  (!values.showcase || !showcaseThemes.some((value) => value === values.theme))
) {
  throw new Error(`Use bun run showcase --theme ${showcaseThemes.join('|')}`)
}
const demo = values.empty ? 'empty' : values.gallery ? 'gallery' : 'catalogue'

const run = Bun.spawnSync(
  [
    'node',
    'node_modules/@playwright/test/cli.js',
    'test',
    '-c',
    'test/visual/playwright.config.ts',
    ...(values.showcase && values.check ? [] : ['--project=desktop']),
    ...(values.check ? [] : ['--headed']),
  ],
  {
    env: {
      ...process.env,
      FORGE_DEMO: values.showcase ? 'showcase' : demo,
      FORGE_SHOWCASE_THEME: values.theme ?? (values.check ? '' : 'editions'),
      FORGE_DEMO_INTERACTIVE: values.check ? '0' : '1',
    },
    stdout: 'inherit',
    stderr: 'inherit',
  },
)
process.exit(run.exitCode)
