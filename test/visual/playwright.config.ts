import { defineConfig } from '@playwright/test'

export default defineConfig({
  testMatch: 'forge.spec.ts',
  workers: 1,
  timeout: 60_000,
  forbidOnly: true,
  reporter: 'list',
  outputDir: '../../test-results/visual',
  snapshotPathTemplate: '{testDir}/references/{projectName}/{arg}{ext}',
  updateSnapshots: 'none',
  use: {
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
