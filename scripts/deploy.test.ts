import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Stands in for Wrangler's CLI, which deploy.ts runs with Node.js.
const fixture = `
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
const args = process.argv.slice(2)
const [command, , operation] = args
assert.ok(args.includes('--env'), 'deploy.ts must pin the Wrangler environment')
console.log('remote command', command, 'env', JSON.stringify(args[args.indexOf('--env') + 1]))
const config = readFileSync(args[args.indexOf('--config') + 1], 'utf8')
if (process.env.FIXTURE_ASSETS) assert.deepEqual(JSON.parse(config), JSON.parse(process.env.FIXTURE_EXPECTED))
else assert.equal(config, process.env.FIXTURE_CONFIG)
if (command === 'd1' && operation === 'apply') console.log('apply called', process.env.WRANGLER_LOG)
if (command === 'd1' && operation === 'list' && process.env.WRANGLER_LOG === 'log') {
  console.log(process.env.FIXTURE_LISTING)
}
if (command === 'deploy') {
  const define = args[args.indexOf('--define') + 1]
  assert.ok(define.startsWith('FORGE_SAME_SITE_PROOF:'))
  console.log('proof', define.slice('FORGE_SAME_SITE_PROOF:'.length))
  console.log('deploy called', process.env.WRANGLER_LOG)
}
`

const applied = '✅ No migrations to apply!'
const readOrigin = 'https://read.fixture.example'
const github = { id: 'github', type: 'github', label: 'GitHub', clientId: 'fixture-id' }
// Non-secret vars an operator sets before the first, unrouted deploy; secrets come later.
const bootstrapVars = {
  FORGE_NAME: 'Fixture Forge',
  READ_ORIGIN: readOrigin,
  MANAGE_ORIGIN: 'https://manage.fixture.example',
  ADMIN_EMAILS: 'owner@example.test',
  AUTH_PROVIDERS: JSON.stringify([github]),
}
const privateConfig = {
  name: 'fixture',
  main: 'src/index.ts',
  routes: [
    { pattern: 'read.fixture.example', custom_domain: true },
    { pattern: 'manage.fixture.example', custom_domain: true },
    { pattern: 'short.fixture.example', custom_domain: true },
  ],
  vars: {
    ...bootstrapVars,
    LOCALE: 'fr',
    TIMEZONE: 'Europe/Paris',
    SHORT_ORIGIN: 'https://short.fixture.example',
    PUBLIC_INDEX: 'true',
    MAX_FILES_PER_ARTEFACT: '2000',
  },
}

const delegatedConfig = {
  ...privateConfig,
  vars: {
    ...privateConfig.vars,
    ADMIN_EMAILS: '',
    AUTH_PROVIDERS: JSON.stringify([
      { id: 'app', type: 'oidc', label: 'App', issuer: 'https://id.fixture.example', clientId: 'forge' },
    ]),
    AUTHORITY: JSON.stringify({
      mode: 'delegated',
      instance: 'forge-fixture',
      application: 'https://app.fixture.example',
      identitySource: 'app',
    }),
  },
}

function deploy(
  config: string,
  { listing = applied, assetSection = '', environment = '', dotenv = '' } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'forge-deploy-test-'))
  try {
    const script = join(root, 'scripts/deploy.ts')
    const operator = join(root, 'operator')
    const path = join(operator, 'wrangler.jsonc')
    const wrangler = join(root, 'node_modules/wrangler/bin')
    mkdirSync(join(root, 'scripts'))
    mkdirSync(join(operator, 'theme'), { recursive: true })
    mkdirSync(wrangler, { recursive: true })
    copyFileSync(join(import.meta.dir, 'deploy.ts'), script)
    for (const helper of ['wrangler-policy.ts', 'strict-json.ts'])
      copyFileSync(join(import.meta.dir, helper), join(root, 'scripts', helper))
    // deploy.ts validates settings with the Worker's own rules, imported from the checkout.
    for (const shared of [
      'src',
      'brand',
      'node_modules/zod',
      'node_modules/tldts',
      'node_modules/tldts-core',
    ]) {
      symlinkSync(join(import.meta.dir, '..', shared), join(root, shared))
    }
    writeFileSync(join(wrangler, '../package.json'), JSON.stringify({ exports: './reader.js' }))
    writeFileSync(
      join(wrangler, '../reader.js'),
      `export { experimental_readRawConfig, unstable_readConfig } from ${JSON.stringify(import.meta.resolve('wrangler'))}`,
    )
    writeFileSync(join(wrangler, 'wrangler.js'), fixture)
    writeFileSync(path, config)
    // Wrangler reads .env files from its working directory, the checkout.
    if (dotenv) writeFileSync(join(root, '.env'), dotenv)
    type AssetSection = { assets?: { directory: string } }
    const expected = Bun.JSONC.parse(config) as AssetSection & { env?: Record<string, AssetSection> }
    if (assetSection) {
      const assets = (assetSection === 'root' ? expected : expected.env?.[assetSection])?.assets
      if (!assets) throw new Error('Missing fixture asset section')
      assets.directory = join(operator, 'theme')
    }
    const result = spawnSync(process.execPath, [script, '--config', path], {
      encoding: 'utf8',
      env: {
        ...process.env,
        FIXTURE_CONFIG: config,
        FIXTURE_EXPECTED: JSON.stringify(expected),
        FIXTURE_LISTING: listing,
        WRANGLER_LOG: 'warn',
        ...(assetSection ? { FIXTURE_ASSETS: '1' } : {}),
        CLOUDFLARE_ENV: environment,
      },
    })
    expect(readdirSync(root).some((name) => name.startsWith('.wrangler-deploy-'))).toBe(false)
    return result
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const listings: [listing: string, allowed: boolean][] = [
  [applied, true],
  ['Migrations to be applied:\n0001_schema.sql', false],
  ['Unexpected successful output', false],
]

for (const [listing, allowed] of listings) {
  test(`deploy ${allowed ? 'accepts' : 'refuses'} Wrangler listing with a quiet parent: ${listing}`, () => {
    const result = deploy(JSON.stringify(privateConfig), { listing })
    expect(result.status, result.stderr).toBe(allowed ? 0 : 1)
    expect(result.stdout).toContain('apply called warn')
    expect(result.stdout).toContain(listing)
    expect(result.stdout.includes('deploy called warn')).toBe(allowed)
  })
}

test('resolves a relative asset directory in an external JSONC config', () => {
  const result = deploy(
    `{
      // Engine paths remain checkout-relative.
      "name": "fixture",
      "main": "src/index.ts",
      "assets": { "directory": "theme", "binding": "THEME", "run_worker_first": true },
      "vars": ${JSON.stringify({ ...bootstrapVars, BRAND: JSON.stringify({ logo: 'logo.svg' }) })},
    }`,
    { assetSection: 'root' },
  )
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('deploy called warn')
})

const workerFirstRule = 'assets.run_worker_first: Must be true'
const notFoundRule = 'assets.not_found_handling: Must be omitted or set to "none"'
const refusedAssets: [name: string, settings: object, rule: string][] = [
  ['omitted Worker-first routing', {}, workerFirstRule],
  ['disabled Worker-first routing', { run_worker_first: false }, workerFirstRule],
  ['pattern-based Worker-first routing', { run_worker_first: ['/example/*'] }, workerFirstRule],
  ['invalid Worker-first routing', { run_worker_first: 'fixture-routing' }, workerFirstRule],
  ['SPA fallback', { run_worker_first: true, not_found_handling: 'single-page-application' }, notFoundRule],
  ['404 page fallback', { run_worker_first: true, not_found_handling: '404-page' }, notFoundRule],
  ['unknown fallback', { run_worker_first: true, not_found_handling: 'fixture-fallback' }, notFoundRule],
]

for (const environment of ['', 'staging']) {
  for (const [name, settings, rule] of refusedAssets) {
    test(`deploy refuses ${name} in the ${environment || 'root'} config before any remote command`, () => {
      const assets = { directory: 'theme', ...settings }
      const config = environment
        ? { ...privateConfig, env: { staging: { vars: bootstrapVars, assets } } }
        : { ...privateConfig, assets }
      const result = deploy(JSON.stringify(config), { environment })
      expect(result.status).toBe(1)
      expect(result.stdout).not.toContain('remote command')
      expect(result.stderr.trim()).toBe(`Deployment aborted: ${rule}`)
    })
  }
}

test('checks inherited theme assets when the selected environment has no override', () => {
  const config = {
    ...privateConfig,
    assets: { directory: 'theme', run_worker_first: false },
    env: { staging: { vars: bootstrapVars } },
  }
  const result = deploy(JSON.stringify(config), { environment: 'staging' })
  expect(result.status).toBe(1)
  expect(result.stdout).not.toContain('remote command')
  expect(result.stderr.trim()).toBe(`Deployment aborted: ${workerFirstRule}`)
})

test('accepts a Worker-first theme and resolves the selected environment’s relative asset directory', () => {
  const config = {
    ...privateConfig,
    assets: { directory: 'theme', run_worker_first: false },
    env: {
      staging: {
        vars: bootstrapVars,
        assets: { directory: 'theme', binding: 'THEME', run_worker_first: true, not_found_handling: 'none' },
      },
    },
  }
  const result = deploy(JSON.stringify(config), { environment: 'staging', assetSection: 'staging' })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('remote command deploy env "staging"')
})

test('deploys an unrouted bootstrap config before any secret is set', () => {
  const config = JSON.stringify({ name: 'fixture', main: 'src/index.ts', routes: [], vars: bootstrapVars })
  const result = deploy(config)
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('deploy called warn')
})

test('checks the environment that CLOUDFLARE_ENV selects', () => {
  const staging = { vars: bootstrapVars }
  const config = JSON.stringify({ name: 'fixture', main: 'src/index.ts', routes: [], env: { staging } })
  const result = deploy(config, { environment: 'staging' })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout.match(/remote command \S+ env "staging"/g)).toHaveLength(3)

  const equal = { vars: { ...bootstrapVars, MANAGE_ORIGIN: readOrigin } }
  const refused = deploy(JSON.stringify({ ...privateConfig, env: { staging: equal } }), {
    environment: 'staging',
  })
  expect(refused.status).toBe(1)
  expect(refused.stdout).not.toContain('remote command')
  expect(refused.stderr).toContain('vars.MANAGE_ORIGIN: Read and manage origins must differ')
})

// The values that earlier templates carried, which an existing configuration may still hold.
for (const [name, value] of [
  ['MANAGE_NAVIGATION', 'sidebar'],
  ['PUBLIC_GALLERY_LAYOUT', 'featured'],
  ['MCP_ALLOWED_ORIGINS', ''],
]) {
  test(`asks to delete the removed ${name} before remote commands`, () => {
    const staging = { vars: { ...bootstrapVars, [name]: value } }
    const config = JSON.stringify({ ...privateConfig, env: { staging } })
    const result = deploy(config, { environment: 'staging' })
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('remote command')
    expect(result.stderr.trim()).toBe(`Deployment aborted: vars.${name}: This setting was removed; delete it`)
  })
}

test('pins Wrangler to the checked root when CLOUDFLARE_ENV is set only in a .env file', () => {
  const equal = { vars: { ...bootstrapVars, MANAGE_ORIGIN: readOrigin } }
  const config = JSON.stringify({ ...privateConfig, env: { staging: equal } })
  const result = deploy(config, { dotenv: 'CLOUDFLARE_ENV=staging\n' })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout.match(/remote command \S+ env ""/g)).toHaveLength(3)
})

const refused: [name: string, config: object, problem: string][] = [
  [
    'equal read and manage origins',
    { ...privateConfig, vars: { ...privateConfig.vars, MANAGE_ORIGIN: readOrigin } },
    'vars.MANAGE_ORIGIN: Read and manage origins must differ',
  ],
  [
    'a short origin equal to the read origin',
    { ...privateConfig, vars: { ...privateConfig.vars, SHORT_ORIGIN: readOrigin } },
    'vars.SHORT_ORIGIN: The short origin must differ from the read and manage origins',
  ],
  [
    'a custom logo without the THEME binding',
    { ...privateConfig, vars: { ...privateConfig.vars, BRAND: JSON.stringify({ logo: 'logo.svg' }) } },
    'vars.BRAND: Custom logo and favicon require the THEME binding',
  ],
  [
    'a missing Forge setting',
    { ...privateConfig, vars: { ...privateConfig.vars, FORGE_NAME: undefined } },
    'vars.FORGE_NAME: ',
  ],
  [
    'duplicate provider IDs',
    { ...privateConfig, vars: { ...privateConfig.vars, AUTH_PROVIDERS: JSON.stringify([github, github]) } },
    'vars.AUTH_PROVIDERS.1.id: Duplicate provider ID or secret name AUTH_GITHUB_CLIENT_SECRET',
  ],
  [
    'a delegated authority without its mutual TLS binding',
    delegatedConfig,
    'mtls_certificates: Delegated authority requires the AUTHORITY_CHANNEL binding',
  ],
  [
    'a delegated authority whose channel is an ordinary service binding',
    { ...delegatedConfig, services: [{ binding: 'AUTHORITY_CHANNEL', service: 'application' }] },
    'mtls_certificates: Delegated authority requires the AUTHORITY_CHANNEL binding',
  ],
  [
    'an authority that names both modes',
    {
      ...delegatedConfig,
      vars: {
        ...delegatedConfig.vars,
        AUTHORITY: `{"mode":"standalone",${delegatedConfig.vars.AUTHORITY.slice(1)}`,
      },
    },
    'vars.AUTHORITY: A key appears twice',
  ],
  [
    'a delegated authority with a local administrator',
    {
      ...privateConfig,
      vars: {
        ...privateConfig.vars,
        AUTHORITY: JSON.stringify({
          mode: 'delegated',
          instance: 'forge-fixture',
          application: 'https://app.fixture.example',
          identitySource: 'github',
        }),
      },
    },
    'vars.ADMIN_EMAILS: Must be empty in delegated mode',
  ],
  [
    'a refused bundling key',
    { ...privateConfig, build: { command: 'true' } },
    'Wrangler config root declares unsupported bundling settings: build',
  ],
  [
    'a refused bundling key in a named environment',
    { ...privateConfig, env: { staging: { alias: { zod: './fixture.js' } } } },
    'Wrangler config staging declares unsupported bundling settings: alias',
  ],
]

const contextual = {
  ...JSON.parse(delegatedConfig.vars.AUTHORITY),
  mode: 'contextual',
  contractVersion: '2',
}
const inherited = { ...contextual, mode: 'contextual-inherited', contractVersion: '3' }
const deployContextual = (authority: object, vars = {}) =>
  deploy(
    JSON.stringify({
      ...delegatedConfig,
      mtls_certificates: [
        { binding: 'AUTHORITY_CHANNEL', certificate_id: '00000000-0000-4000-8000-000000000000' },
      ],
      vars: { ...delegatedConfig.vars, AUTHORITY: JSON.stringify(authority), ...vars },
    }),
  )

test.each([
  ['2', contextual],
  ['3', inherited],
])('deploy accepts a complete contextual authority under contract version %s', (_, authority) => {
  const accepted = deployContextual(authority)
  expect(accepted.status, accepted.stderr).toBe(0)
})

const privateAuthority = {
  ...inherited,
  service: 'example-authority',
  application: 'https://example-authority.invalid',
}
const privateChannel = {
  binding: 'AUTHORITY_CHANNEL',
  service: 'example-authority',
  entrypoint: 'ForgeAuthority',
  props: { instance: 'forge-fixture' },
}
const certificate = {
  binding: 'AUTHORITY_CHANNEL',
  certificate_id: '00000000-0000-4000-8000-000000000000',
}
const rateLimiter = {
  name: 'AUTHORITY_CHANNEL',
  namespace_id: '1',
  simple: { limit: 1, period: 60 },
}
const privateSection = (authority: object, bindings: object) => ({
  vars: { ...delegatedConfig.vars, AUTHORITY: JSON.stringify(authority) },
  ...bindings,
})
const deployPrivate = (authority: object, bindings: object) =>
  deploy(JSON.stringify({ ...delegatedConfig, ...privateSection(authority, bindings) }))

test.each([
  ['alone', { services: [privateChannel] }],
  ['beside unrelated bindings', { services: [{ binding: 'OTHER', service: 'other' }, privateChannel] }],
  ['with remote switched off', { services: [{ ...privateChannel, remote: false }] }],
  [
    'beside another rate limiter and a preview of its own',
    {
      services: [privateChannel],
      ratelimits: [{ ...rateLimiter, name: 'LIMITER' }],
      previews: { services: [privateChannel] },
    },
  ],
  [
    'beside a resource of that name bound under another',
    {
      services: [privateChannel],
      workflows: [
        {
          binding: 'AUTHORITY_WORKFLOW',
          name: 'AUTHORITY_CHANNEL',
          class_name: 'Example',
          script_name: 'example-workflows',
        },
      ],
    },
  ],
])('deploy accepts the private channel of contract version 3 %s', (_, bindings) => {
  const accepted = deployPrivate(privateAuthority, bindings)
  expect(accepted.status, accepted.stderr).toBe(0)
  expect(accepted.stdout).toContain('deploy called')
})

const misbound = 'Deployment aborted: services: AUTHORITY_CHANNEL must bind exactly'
const unsupported = 'Deployment aborted: vars.AUTHORITY: '
const services = [privateChannel]
const bound = (change: object) => ({ services: [{ ...privateChannel, ...change }] })
test.each<[string, object, object, string]>([
  ['no binding', privateAuthority, {}, misbound],
  ['another binding name', privateAuthority, bound({ binding: 'OTHER' }), misbound],
  ['a certificate binding', privateAuthority, { mtls_certificates: [certificate] }, misbound],
  ['another service', privateAuthority, bound({ service: 'other' }), misbound],
  ['no entrypoint', privateAuthority, bound({ entrypoint: undefined }), misbound],
  ['another entrypoint', privateAuthority, bound({ entrypoint: 'default' }), misbound],
  ['an environment', privateAuthority, bound({ environment: 'production' }), misbound],
  ['another account', privateAuthority, bound({ cross_account_grant: 'grant' }), misbound],
  ['an active remote binding', privateAuthority, bound({ remote: true }), misbound],
  ['no props', privateAuthority, bound({ props: undefined }), misbound],
  ['empty props', privateAuthority, bound({ props: {} }), misbound],
  ['another instance', privateAuthority, bound({ props: { instance: 'other' } }), misbound],
  ['an extra prop', privateAuthority, bound({ props: { instance: 'forge-fixture', role: 'x' } }), misbound],
  ['two service bindings', privateAuthority, { services: [privateChannel, privateChannel] }, 'multiple'],
  [
    'two services of one name',
    privateAuthority,
    { services: [privateChannel, { ...privateChannel, service: 'other' }] },
    'multiple',
  ],
  [
    'a competing certificate binding',
    privateAuthority,
    { services, mtls_certificates: [certificate] },
    'AUTHORITY_CHANNEL assigned to',
  ],
  [
    'a competing rate limiter',
    privateAuthority,
    { services, ratelimits: [rateLimiter] },
    'Deployment aborted: AUTHORITY_CHANNEL: Must not also name',
  ],
  [
    'a competing email binding',
    privateAuthority,
    { services, send_email: [{ name: 'AUTHORITY_CHANNEL' }] },
    'Deployment aborted: AUTHORITY_CHANNEL: Must not also name',
  ],
  [
    'a rate limiter that competes with the certificate',
    inherited,
    { mtls_certificates: [certificate], ratelimits: [rateLimiter] },
    'Deployment aborted: AUTHORITY_CHANNEL: Must not also name',
  ],
  [
    'a competing certificate binding without the option',
    inherited,
    { services, mtls_certificates: [certificate] },
    'AUTHORITY_CHANNEL assigned to',
  ],
  [
    'a private binding without the option',
    inherited,
    { services },
    'Deployment aborted: mtls_certificates: Delegated authority requires',
  ],
  [
    'a private origin without the option',
    { ...inherited, application: 'https://example-authority.invalid' },
    { services },
    'Deployment aborted: mtls_certificates: Delegated authority requires',
  ],
  [
    'the option under version 2',
    { ...privateAuthority, mode: 'contextual', contractVersion: '2' },
    { services },
    unsupported,
  ],
  [
    'the option under version 1',
    { ...privateAuthority, mode: 'delegated', contractVersion: undefined },
    { services },
    unsupported,
  ],
  ['the option in standalone', { mode: 'standalone', service: 'example-authority' }, {}, unsupported],
  [
    'an invalid service',
    { ...privateAuthority, service: 'Example' },
    { services },
    'vars.AUTHORITY.service: ',
  ],
  [
    'another logical origin',
    { ...privateAuthority, application: 'https://app.fixture.example' },
    { services },
    'vars.AUTHORITY.application: Must be https://<service>.invalid',
  ],
])(
  'deploy refuses a private channel with %s before any remote command',
  (_, authority, bindings, problem) => {
    const refused = deployPrivate(authority, bindings)
    expect(refused.status).toBe(1)
    expect(refused.stdout).not.toContain('remote command')
    expect(refused.stderr).toContain(problem)
  },
)

// The root is complete each time: a named environment inherits neither its variables nor its bindings.
test.each<[string, object, string | undefined]>([
  ['accepts a complete', { services }, undefined],
  ['refuses an unbound', {}, misbound],
  ['refuses a misdirected', bound({ service: 'other' }), misbound],
])('deploy %s private channel in the selected environment', (_, bindings, problem) => {
  const config = {
    ...delegatedConfig,
    ...privateSection(privateAuthority, { services }),
    env: { staging: privateSection(privateAuthority, bindings) },
  }
  const result = deploy(JSON.stringify(config), { environment: 'staging' })
  expect(result.status, result.stderr).toBe(problem === undefined ? 0 : 1)
  if (problem === undefined) return
  expect(result.stdout).not.toContain('remote command')
  expect(result.stderr).toContain(problem)
})

test.each([
  ['service', '"service":"example-authority",', '"other"'],
  ['instance', '"instance":"forge-fixture"', '"other"'],
  ['services', '"services":[', '[]'],
])('deploy refuses a private channel that writes the key %s twice', (key, once, other) => {
  const text = JSON.stringify({ ...delegatedConfig, ...privateSection(privateAuthority, { services }) })
  const twice = text.replace(once, `"${key}":${other},${once}`)
  expect(twice).not.toBe(text)
  const refused = deploy(twice)
  expect(refused.status).toBe(1)
  expect(refused.stdout).not.toContain('remote command')
  expect(refused.stderr).toContain(`Wrangler config repeats the key "${key}"`)
})

test('deploy accepts a private channel beside a JSON variable that mentions its name', () => {
  const section = privateSection(privateAuthority, { services })
  const vars = { ...section.vars, EXTRA: { name: 'AUTHORITY_CHANNEL' } }
  const accepted = deploy(JSON.stringify({ ...delegatedConfig, ...section, vars }))
  expect(accepted.status, accepted.stderr).toBe(0)
})

const hiding: [string, object][] = [
  ['binding', { binding: 'other' }],
  ['bindings', { bindings: [{ name: 'other' }] }],
]
const channels: [string, object, object][] = [
  ['private channel', privateAuthority, { services }],
  ['certificate', inherited, { mtls_certificates: [certificate] }],
]
test.each(
  channels.flatMap(([channel, authority, bindings]) =>
    hiding.map(([name, extra]) => [channel, name, authority, bindings, extra] as const),
  ),
)('deploy refuses a variable that competes with the %s beside one called %s', (...row) => {
  const [, , authority, bindings, extra] = row
  const section = privateSection(authority, bindings)
  const vars = { ...section.vars, ...extra, AUTHORITY_CHANNEL: 'text' }
  const refused = deploy(JSON.stringify({ ...delegatedConfig, ...section, vars }))
  expect(refused.status).toBe(1)
  expect(refused.stdout).not.toContain('remote command')
  expect(refused.stderr).toContain('Deployment aborted: AUTHORITY_CHANNEL: Must not also name')
})

test('deploy reads an escaped AUTHORITY key when it looks for repeated keys', () => {
  const config = { ...delegatedConfig, ...privateSection(privateAuthority, { services }) }
  const text = JSON.stringify(config)
    .replace('"AUTHORITY"', '"\\u0041UTHORITY"')
    .replace('"service":"example-authority",', '"service":"other","service":"example-authority",')
  expect(text).not.toContain('"AUTHORITY"')
  const refused = deploy(text)
  expect(refused.status).toBe(1)
  expect(refused.stdout).not.toContain('remote command')
  expect(refused.stderr).toContain('Wrangler config repeats the key "service"')
})

const restricted = { EXTERNAL_SHARING: '{"restricted":false}' }
test.each<[string, object, object, string]>([
  [
    'version 2 without its version',
    { ...contextual, contractVersion: undefined },
    {},
    'vars.AUTHORITY.contractVersion: ',
  ],
  ['version 2 in delegated mode', { ...contextual, mode: 'delegated' }, {}, 'vars.AUTHORITY: '],
  ['version 2 with external sharing', contextual, restricted, 'vars.EXTERNAL_SHARING: Must be omitted'],
  [
    'the mode of version 2 with version 3',
    { ...contextual, contractVersion: '3' },
    {},
    'vars.AUTHORITY.contractVersion: ',
  ],
  [
    'the mode of version 3 with version 2',
    { ...inherited, contractVersion: '2' },
    {},
    'vars.AUTHORITY.contractVersion: ',
  ],
  ['version 3 with external sharing', inherited, restricted, 'vars.EXTERNAL_SHARING: Must be omitted'],
])('deploy refuses a contextual authority that could enforce less: %s', (_, authority, vars, problem) => {
  const refused = deployContextual(authority, vars)
  expect(refused.status).toBe(1)
  expect(refused.stdout).not.toContain('remote command')
  expect(refused.stderr).toContain(`Deployment aborted: ${problem}`)
})

test('deploy refuses a file that declares its authority, or what holds it, twice', () => {
  const channel = { binding: 'AUTHORITY_CHANNEL', certificate_id: '00000000-0000-4000-8000-000000000000' }
  const { AUTHORITY: legacy, ...vars } = delegatedConfig.vars
  const contextual = JSON.stringify({ ...JSON.parse(legacy), mode: 'contextual', contractVersion: '2' })
  const declared = (value: string) => `"AUTHORITY": ${JSON.stringify(value)}`
  const others = JSON.stringify(vars).slice(1, -1)
  const file = (sections: string) =>
    JSON.stringify({ ...privateConfig, vars: undefined, mtls_certificates: [channel] })
      .slice(0, -1)
      .concat(', /* "vars": {} */ ', sections, ' // "vars"\n}')
  const alone = `"vars": { ${others}, ${declared(contextual)} }`

  const accepted = deploy(file(alone))
  expect(accepted.status, accepted.stderr).toBe(0)
  for (const [sections, key] of [
    [`"vars": { ${others}, ${declared(contextual)}, ${declared(legacy)} }`, 'AUTHORITY'],
    [`"vars": { ${others}, ${declared(legacy)}, ${declared(contextual)} }`, 'AUTHORITY'],
    [`${alone}, "vars": ${JSON.stringify(bootstrapVars)}`, 'vars'],
  ]) {
    const refused = deploy(file(sections))
    expect(refused.status).toBe(1)
    expect(refused.stdout).not.toContain('remote command')
    expect(refused.stderr.trim()).toBe(`Deployment aborted: Wrangler config repeats the key "${key}"`)
  }
})

test('deploy accepts a complete delegated authority with its mutual TLS binding', () => {
  const channel = { binding: 'AUTHORITY_CHANNEL', certificate_id: '00000000-0000-4000-8000-000000000000' }
  const result = deploy(JSON.stringify({ ...delegatedConfig, mtls_certificates: [channel] }))
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('deploy called')
})

for (const [name, config, problem] of refused) {
  test(`deploy stops before any remote command for ${name}`, () => {
    const result = deploy(JSON.stringify(config))
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('remote command')
    expect(result.stderr).toContain(problem)
    expect(result.stderr).not.toContain(readOrigin)
  })
}

for (const [name, read, manage, allowed] of [
  ['shared example.com', 'https://read.example.com', 'https://manage.example.com', true],
  ['shared test name', 'https://read.fixture.test', 'https://manage.fixture.test', true],
  ['different synthetic sites', 'https://read.one.test', 'https://manage.two.test', false],
  ['multiple-label public suffix', 'https://read.fixture.co.uk', 'https://manage.fixture.co.uk', true],
  ['different co.uk sites', 'https://one.co.uk', 'https://two.co.uk', false],
  ['private suffix same tenant', 'https://read.fixture.github.io', 'https://manage.fixture.github.io', true],
  ['private suffix different tenants', 'https://one.github.io', 'https://two.github.io', false],
  ['wildcard same site', 'https://read.fixture.ck', 'https://manage.fixture.ck', false],
  [
    'wildcard shared registrable site',
    'https://read.site.fixture.ck',
    'https://manage.site.fixture.ck',
    true,
  ],
  ['unknown suffix', 'https://read.fixture.unknown', 'https://manage.fixture.unknown', false],
  ['same hostname different ports', 'https://fixture.com:444', 'https://fixture.com:445', false],
  ['IP addresses', 'https://127.0.0.1', 'https://127.0.0.2', false],
  ['trailing dot', 'https://read.example.com.', 'https://manage.example.com.', false],
] as const) {
  test(`deploy ${allowed ? 'accepts' : 'refuses'} ${name}`, () => {
    const config = {
      ...privateConfig,
      vars: { ...privateConfig.vars, READ_ORIGIN: read, MANAGE_ORIGIN: manage },
    }
    const result = deploy(JSON.stringify(config))
    expect(result.status).toBe(allowed ? 0 : 1)
    if (allowed) {
      expect(result.stdout).toContain(`proof ${JSON.stringify(JSON.stringify([read, manage]))}`)
    } else {
      expect(result.stdout).not.toContain('remote command')
      expect(result.stderr).toContain('vars.MANAGE_ORIGIN:')
    }
  })
}
