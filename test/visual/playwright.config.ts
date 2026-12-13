import { defineConfig } from '@playwright/test'
import { httpsPort } from './protocol'

export default defineConfig({
  testMatch: process.env.FORGE_VISUAL_THEMES === '1' ? 'themes.spec.ts' : 'forge.spec.ts',
  workers: 1,
  timeout: 60_000,
  forbidOnly: true,
  reporter: 'list',
  outputDir: '../../test-results/visual',
  snapshotPathTemplate: '{testDir}/references/{projectName}/{arg}{ext}',
  updateSnapshots: 'none',
  use: {
    launchOptions: { args: [`--host-resolver-rules=MAP *.forge.example 127.0.0.1:${httpsPort}`] },
    ignoreHTTPSErrors: true, // Ephemeral local certificate; the container only has loopback.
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
