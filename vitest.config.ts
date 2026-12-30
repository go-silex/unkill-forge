import { readFileSync } from 'node:fs'
import nodeModule from 'node:module'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'
import coverageScope from './config/coverage-scope.json' with { type: 'json' }

const visualPort = Number(process.env.FORGE_VISUAL_PORT)

// The synthetic counterpart of the private authority channel, a Worker of its own (test/private-authority.ts).
const compatibility = {
  compatibilityDate: '2026-08-01',
  compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
}
const counterpart = 'example-authority'
const privateEntrypoint = (props?: Record<string, string>) => ({
  name: counterpart,
  entrypoint: 'ForgeAuthority',
  ...(props && { props }),
})
// Miniflare runs the counterpart as it is given, so its types are removed here. Only Node.js can, and Knip
// loads this file in Bun: call this from the pool options alone, which only Vitest evaluates.
const module = (name: string) => ({
  type: 'ESModule' as const,
  path: name,
  contents: nodeModule.stripTypeScriptTypes(readFileSync(`${import.meta.dirname}/test/${name}.ts`, 'utf8')),
})

export default defineConfig({
  test: {
    ...(visualPort && { fsModuleCache: false }),
    projects: [
      {
        plugins: [
          cloudflareTest(async () => ({
            main: './src/index.ts',
            miniflare: {
              ...compatibility,
              d1Databases: ['DB'],
              r2Buckets: ['BLOBS'],
              kvNamespaces: ['OAUTH_KV'],
              bindings: {
                TEST_MIGRATIONS: await readD1Migrations('./migrations'),
                ...(visualPort && { VISUAL_PORT: visualPort }),
              },
              serviceBindings: {
                PRIVATE_AUTHORITY: privateEntrypoint({ instance: 'forge-inherited-example' }),
                PRIVATE_NO_PROPS: privateEntrypoint(),
                PRIVATE_EXTRA_PROP: privateEntrypoint({ instance: 'forge-inherited-example', extra: 'x' }),
                PRIVATE_OTHER_INSTANCE: privateEntrypoint({ instance: 'another-forge' }),
                PRIVATE_OTHER_PROP: privateEntrypoint({ installation: 'forge-inherited-example' }),
                PUBLIC_AUTHORITY: counterpart,
                PRIVATE_BENCH: { name: counterpart, entrypoint: 'Bench' },
              },
              workers: [
                {
                  name: counterpart,
                  ...compatibility,
                  modules: [module('private-authority'), module('synthetic-application')],
                },
              ],
            },
          })),
        ],
        test: {
          name: 'worker',
          // Tests write D1 and R2 to disk: on a busy one, correct tests exceed Vitest's default 5 seconds.
          testTimeout: visualPort ? (process.env.FORGE_DEMO_INTERACTIVE === '1' ? 0 : 60_000) : 20_000,
          // Vitest otherwise replaces even raw stylesheet imports with empty strings.
          css: { include: /\/examples\/themes\/[^/]+\/theme\.css/ },
          include: ['test/**/*.test.ts', ...(visualPort ? ['test/visual/worker.ts'] : [])],
          exclude: ['test/browser/**'],
        },
      },
      {
        // Bun exercises the generated scripts; the same fixtures exercise instrumented TS here.
        test: {
          name: 'reading-room-browser',
          alias: { 'bun:test': 'vitest' },
          include: ['scripts/{guest-protocol,comments-panel}.test.ts', 'test/browser/**/*.test.ts'],
        },
      },
    ],
    coverage: {
      // Workerd does not expose the V8 coverage profiler.
      provider: 'istanbul',
      ...coverageScope,
      reporter: ['text-summary', 'json-summary'],
    },
  },
})
