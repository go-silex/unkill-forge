import { spawnSync } from 'node:child_process'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parse } from 'tldts'
import { z } from 'zod'
import { checkAuthority } from '../src/authority.ts'
import { distinctDnsHosts, reservedSameSite } from '../src/same-site.ts'
import { checkSettings, settings, settingsIssues } from '../src/settings.ts'
import { assertUnambiguousJson } from './strict-json.ts'
import { blockedSettings } from './wrangler-policy.ts'

const args = process.argv.slice(2)
if (args.length !== 0 && (args.length !== 2 || args[0] !== '--config' || !args[1])) {
  console.error('Usage: bun run deploy -- [--config <path>]')
  process.exit(2)
}

const root = join(import.meta.dir, '..')
const wrangler = join(root, 'node_modules/wrangler/bin/wrangler.js')
// Settings that no longer exist. The Worker ignores them, so only this check can say so.
const removedSettings = ['MANAGE_NAVIGATION', 'PUBLIC_GALLERY_LAYOUT', 'MCP_ALLOWED_ORIGINS']
const copy = args[1] && join(root, `.wrangler-deploy-${process.pid}.jsonc`)
// The one section checked and deployed: this process's CLOUDFLARE_ENV, or the root when unset or empty.
// Every Wrangler call gets it as `--env`, which wins over a CLOUDFLARE_ENV in Wrangler's .env files.
const target = process.env.CLOUDFLARE_ENV ?? ''
let proof: string | undefined
{
  const external = args[1] ? resolve(args[1]) : join(root, 'wrangler.jsonc')
  // Load the same effective configuration Wrangler will deploy.
  const { experimental_readRawConfig, unstable_readConfig } = await import('wrangler')
  const { rawConfig } = experimental_readRawConfig({ config: external }, { useRedirectIfAvailable: false })
  // Wrangler inherits the whole root assets section unless the selected environment overrides it.
  // Check these settings before Wrangler's schema diagnostics can print their values.
  const configuredAssets = (target ? rawConfig.env?.[target]?.assets : undefined) ?? rawConfig.assets
  const problems: string[] = []
  // Wrangler keeps the last of two equal keys without a word, so a file that declares an authority could
  // name two, or a second `vars` could drop it. Only the text still shows both.
  const text = readFileSync(external, 'utf8')
  const unescaped = text.replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
  if (unescaped.includes('"AUTHORITY"')) {
    const comments = /"(?:[^"\\]|\\.)*"|\/\/.*|\/\*[\s\S]*?\*\//g
    try {
      assertUnambiguousJson(
        text.replace(comments, (match) => (match.startsWith('"') ? match : ' ')),
        'Wrangler config',
      )
    } catch (error) {
      problems.push(error instanceof Error ? error.message : 'Wrangler config is ambiguous')
    }
  }
  if (configuredAssets) {
    if (configuredAssets.run_worker_first !== true) {
      problems.push('assets.run_worker_first: Must be true')
    }
    if (configuredAssets.not_found_handling !== undefined && configuredAssets.not_found_handling !== 'none') {
      problems.push('assets.not_found_handling: Must be omitted or set to "none"')
    }
  }
  if (!problems.length) {
    // Wrangler refuses here a second binding of one name, except those checked below.
    const { vars, assets, mtls_certificates, services, ratelimits, send_email } = unstable_readConfig(
      { config: external, env: target },
      { hideWarnings: true, useRedirectIfAvailable: false },
    )
    // Check what the Worker would refuse before any remote change. Secrets are set separately and
    // are not needed here, so the first, unrouted deploy passes.
    const parsed = settings
      .extend({ THEME: z.literal(true).optional() })
      .superRefine((value, ctx) => checkSettings(value, ctx, true))
      .superRefine((value, ctx) => checkAuthority(value, vars, ctx))
      .safeParse({ ...vars, THEME: assets?.binding === 'THEME' || undefined })
    problems.push(...blockedSettings(rawConfig))
    for (const name of removedSettings)
      if (Object.hasOwn(vars, name)) problems.push(`vars.${name}: This setting was removed; delete it`)
    if (!parsed.success) problems.push(...settingsIssues(parsed.error).map((issue) => `vars.${issue}`))
    if (parsed.success) {
      // Only here can the type and target of the channel be told: the Worker sees just its `fetch`.
      const authority = parsed.data.AUTHORITY
      const isChannel = ({ binding }: { binding: string }) => binding === 'AUTHORITY_CHANNEL'
      // The names that its count (`getBindingNames`) misses: lists keyed by `name`, and every variable once
      // one of them is called `binding` or `bindings`, which it then takes for the binding itself.
      const uncounted = [...Object.keys(vars), ...[...ratelimits, ...send_email].map(({ name }) => name)]
      if (authority.mode === 'delegated' && uncounted.includes('AUTHORITY_CHANNEL'))
        problems.push('AUTHORITY_CHANNEL: Must not also name a variable, a rate limiter or an email binding')
      if ('service' in authority && authority.service !== undefined) {
        // Strict, so that no other environment, account or remote target can be named beside the service.
        const channel = z.strictObject({
          binding: z.string(),
          service: z.literal(authority.service),
          entrypoint: z.literal('ForgeAuthority'),
          props: z.strictObject({ instance: z.literal(authority.instance) }),
          remote: z.literal(false).optional(),
        })
        if (!channel.safeParse(services?.find(isChannel)).success)
          problems.push(
            'services: AUTHORITY_CHANNEL must bind exactly the service of AUTHORITY, entrypoint ForgeAuthority and props.instance equal to its instance',
          )
      } else if (authority.mode === 'delegated' && !mtls_certificates.some(isChannel))
        problems.push('mtls_certificates: Delegated authority requires the AUTHORITY_CHANNEL binding')
      const { READ_ORIGIN, MANAGE_ORIGIN } = parsed.data
      const hosts = distinctDnsHosts(READ_ORIGIN, MANAGE_ORIGIN)
      if (hosts?.some((host) => host.endsWith('.'))) {
        problems.push('vars.MANAGE_ORIGIN: Read and manage origins must not use a trailing DNS dot')
      } else if (hosts && !reservedSameSite(...hosts)) {
        const options = { allowPrivateDomains: true }
        const domains = hosts.map((host) => {
          const result = parse(host, options)
          return result.isIcann || result.isPrivate ? result.domain : null
        })
        if (!domains[0] || domains[0] !== domains[1])
          problems.push('vars.MANAGE_ORIGIN: Read and manage origins must be on the same known site')
      }
      if (hosts) proof = JSON.stringify([READ_ORIGIN, MANAGE_ORIGIN])
    }
  }
  if (problems.length) {
    for (const problem of problems) console.error(`Deployment aborted: ${problem}`)
    process.exit(1)
  }
  if (copy) {
    let contents: string | Buffer
    if (configuredAssets?.directory && !isAbsolute(configuredAssets.directory)) {
      configuredAssets.directory = resolve(dirname(external), configuredAssets.directory)
      contents = JSON.stringify(rawConfig)
    } else {
      contents = readFileSync(external)
    }
    writeFileSync(copy, contents, { mode: 0o600, flag: 'wx' })
  }
}

try {
  for (const command of [
    ['d1', 'migrations', 'apply', 'DB', '--remote'],
    ['d1', 'migrations', 'list', 'DB', '--remote'],
    ['deploy'],
  ]) {
    const listing = command[2] === 'list'
    // Wrangler requires Node.js.
    const flags = [
      '--env',
      target,
      '--config',
      copy ?? join(root, 'wrangler.jsonc'),
      ...(command[0] === 'deploy' ? ['--define', `FORGE_SAME_SITE_PROOF:${JSON.stringify(proof)}`] : []),
    ]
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
