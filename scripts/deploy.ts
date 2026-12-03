import { spawnSync } from 'node:child_process'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { checkSettings, settings, settingsIssues } from '../src/settings.ts'
import { blockedSettings } from './wrangler-policy.ts'

const args = process.argv.slice(2)
if (args.length !== 0 && (args.length !== 2 || args[0] !== '--config' || !args[1])) {
  console.error('Usage: bun run deploy -- [--config <path>]')
  process.exit(2)
}

const root = join(import.meta.dir, '..')
const wrangler = join(root, 'node_modules/wrangler/bin/wrangler.js')
const copy = args[1] && join(root, `.wrangler-deploy-${process.pid}.jsonc`)
// The one section checked and deployed: this process's CLOUDFLARE_ENV, or the root when unset or empty.
// Every Wrangler call gets it as `--env`, which wins over a CLOUDFLARE_ENV in Wrangler's .env files.
const target = process.env.CLOUDFLARE_ENV ?? ''
if (copy) {
  const external = resolve(args[1] ?? '')
  // Lazy: load Wrangler's large bundle only when an external config must be copied.
  const { experimental_readRawConfig, unstable_readConfig } = await import('wrangler')
  const { rawConfig } = experimental_readRawConfig({ config: external }, { useRedirectIfAvailable: false })
  // Wrangler inherits the whole root assets section unless the selected environment overrides it.
  // Check these settings before Wrangler's schema diagnostics can print their values.
  const configuredAssets = (target ? rawConfig.env?.[target]?.assets : undefined) ?? rawConfig.assets
  const problems: string[] = []
  if (configuredAssets) {
    if (configuredAssets.run_worker_first !== true) {
      problems.push('assets.run_worker_first: Must be true')
    }
    if (configuredAssets.not_found_handling !== undefined && configuredAssets.not_found_handling !== 'none') {
      problems.push('assets.not_found_handling: Must be omitted or set to "none"')
    }
  }
  if (!problems.length) {
    const { vars, assets } = unstable_readConfig(
      { config: external, env: target },
      { hideWarnings: true, useRedirectIfAvailable: false },
    )
    // Check what the Worker would refuse before any remote change. Secrets are set separately and
    // are not needed here, so the first, unrouted deploy passes.
    const parsed = settings
      .extend({ THEME: z.literal(true).optional() })
      .superRefine(checkSettings)
      .safeParse({ ...vars, THEME: assets?.binding === 'THEME' || undefined })
    problems.push(...blockedSettings(rawConfig))
    if (!parsed.success) problems.push(...settingsIssues(parsed.error).map((issue) => `vars.${issue}`))
  }
  if (problems.length) {
    for (const problem of problems) console.error(`Deployment aborted: ${problem}`)
    process.exit(1)
  }
  const directory = rawConfig.assets?.directory
  const contents =
    typeof directory === 'string' && directory && !isAbsolute(directory)
      ? JSON.stringify({
          ...rawConfig,
          assets: { ...rawConfig.assets, directory: resolve(dirname(external), directory) },
        })
      : readFileSync(external)
  writeFileSync(copy, contents, { mode: 0o600, flag: 'wx' })
}

try {
  for (const command of [
    ['d1', 'migrations', 'apply', 'DB', '--remote'],
    ['d1', 'migrations', 'list', 'DB', '--remote'],
    ['deploy'],
  ]) {
    const listing = command[2] === 'list'
    // Wrangler requires Node.js.
    const flags = ['--env', target, ...(copy ? ['--config', copy] : [])]
    const result = spawnSync('node', [wrangler, ...command, ...flags], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['inherit', listing ? 'pipe' : 'inherit', 'inherit'],
      ...(listing ? { env: { ...process.env, FORCE_COLOR: '0', WRANGLER_LOG: 'log' } } : {}),
    })
    if (listing) process.stdout.write(result.stdout ?? '')
    if (result.status !== 0) {
      if (result.error) console.error(result.error.message)
      process.exitCode = result.status ?? 1
      break
    }
    // The pinned Wrangler CLI can return success after a declined apply. Fail closed on unknown output.
    if (
      listing &&
      !result.stdout?.split(/\r?\n/).some((line) => line.trim() === '✅ No migrations to apply!')
    ) {
      console.error('Deployment aborted: Wrangler did not confirm that all D1 migrations are applied.')
      process.exitCode = 1
      break
    }
  }
} finally {
  if (copy) unlinkSync(copy)
}
