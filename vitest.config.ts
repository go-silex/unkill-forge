import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'
import coverageScope from './config/coverage-scope.json' with { type: 'json' }

const visualPort = Number(process.env.FORGE_VISUAL_PORT)

export default defineConfig({
  test: {
    ...(visualPort && { fsModuleCache: false }),
    projects: [
      {
        plugins: [
          cloudflareTest({
            main: './src/index.ts',
            miniflare: {
              compatibilityDate: '2026-08-01',
              compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
              d1Databases: ['DB'],
              r2Buckets: ['BLOBS'],
              kvNamespaces: ['OAUTH_KV'],
              bindings: {
                TEST_MIGRATIONS: await readD1Migrations('./migrations'),
                ...(visualPort && { VISUAL_PORT: visualPort }),
              },
            },
          }),
        ],
        test: {
          name: 'worker',
          ...(visualPort && { testTimeout: process.env.FORGE_DEMO_INTERACTIVE === '1' ? 0 : 60_000 }),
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
