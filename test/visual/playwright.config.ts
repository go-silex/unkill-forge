import { defineConfig } from '@playwright/test'
import { httpsPort } from './protocol'

const demo = process.env.FORGE_DEMO
const visualSpec =
  process.env.FORGE_EXAMPLES === '1'
    ? [
        'demo.spec.ts',
        'showcase.spec.ts',
        'pages.spec.ts',
        'themes.spec.ts',
        'decks.spec.ts',
        'roles.spec.ts',
      ]
    : process.env.FORGE_VISUAL_THEMES === '1'
      ? 'themes.spec.ts'
      : [
          'forge.spec.ts',
          'document-bar.spec.ts',
          'document-panels.spec.ts',
          'document-lifecycle.spec.ts',
          'facets.spec.ts',
          'favourites.spec.ts',
          'folders.spec.ts',
          'folder-share.spec.ts',
          'visitors.spec.ts',
          'bindings.spec.ts',
          'delegated-examples.spec.ts',
          'delegated-creation.spec.ts',
          'delegated-document.spec.ts',
          'delegated-sharing.spec.ts',
          'delegated-transfer.spec.ts',
          'delegated-access.spec.ts',
          'delegated-access-reset.spec.ts',
          'delegated-openings.spec.ts',
          'delegated-account.spec.ts',
          'page-anchors.spec.ts',
          'quote-identity.spec.ts',
          'read-session.spec.ts',
          'sharing.spec.ts',
          'sidebar.spec.ts',
        ]

export default defineConfig({
  testMatch: demo === 'showcase' ? 'showcase.spec.ts' : demo ? 'demo.spec.ts' : visualSpec,
  workers: 1,
  timeout: process.env.FORGE_DEMO_INTERACTIVE === '1' ? 0 : 60_000,
  forbidOnly: true,
  reporter: 'list',
  outputDir: '../../test-results/visual',
  snapshotPathTemplate: '{testDir}/references/{projectName}/{arg}{ext}',
  updateSnapshots: 'none',
  use: {
    launchOptions: {
      args: [
        '--no-proxy-server',
        `--host-resolver-rules=MAP *.forge.example 127.0.0.1:${httpsPort}, MAP pages.test 127.0.0.1, MAP * ~NOTFOUND`,
      ],
    },
    ignoreHTTPSErrors: true, // Ephemeral certificate on the two loopback origins.
    serviceWorkers: 'block',
    screenshot: 'only-on-failure',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
    deviceScaleFactor: 1,
  },
  projects: [
    {
      name: 'desktop',
      use: { viewport: { width: 1366, height: 900 }, locale: 'en-US', colorScheme: 'light' },
    },
    {
      name: 'mobile',
      use: {
        viewport: { width: 390, height: 844 },
        locale: 'fr-FR',
        colorScheme: 'dark',
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
})
