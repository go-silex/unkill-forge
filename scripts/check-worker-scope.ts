import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { experimental_readRawConfig, unstable_readConfig } from 'wrangler'
import { checkInstallConfig } from './check-install-config.ts'
import { inCoverageScope, inLengthScope, matchesGlob, worktreePaths } from './source-scope.ts'
import { readUpload, type UploadFile } from './upload-parts.ts'

const root = join(import.meta.dir, '..')
const wrangler = join(root, 'node_modules/wrangler/bin/wrangler.js')
const configNames = ['wrangler.json', 'wrangler.jsonc', 'wrangler.toml']
// Commands, module collection/resolution, and files injected outside the JS/TS graph.
const blockedOptions = [
  'alias',
  'base_dir',
  'build',
  'containers',
  'data_blobs',
  'find_additional_modules',
  'no_bundle',
  'pages_build_output_dir',
  'preserve_file_names',
  'python_modules',
  'rules',
  'site',
  'text_blobs',
  'unsafe',
  'wasm_modules',
]
const capture = new URL('./capture-worker-outputs.ts', import.meta.url)
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const dataTypes = new Set([
  'application/json',
  'application/octet-stream',
  'application/source-map',
  'text/plain',
])

function uploadParts(path: string, outdir: string) {
  const { metadata, files } = readUpload(readFileSync(path)) as {
    metadata: { main_module?: string; body_part?: string }
    files: UploadFile[]
  }
  const parts = new Map<string, UploadFile>()
  for (const part of files) {
    const path = relative(outdir, resolve(outdir, part.name))
    if (parts.has(path)) throw new Error(`Wrangler upload contains colliding module names: ${path}`)
    parts.set(path, part)
  }
  return { main: (metadata.main_module ?? metadata.body_part) as string, parts }
}

let temporary: string | undefined

try {
  checkInstallConfig()
  const configs = configNames.filter((name) => lstatSync(join(root, name), { throwIfNoEntry: false }))
  if (configs.length !== 1) {
    throw new Error(`expected exactly one root Wrangler config; found ${configs.join(', ') || 'none'}`)
  }
  // Use the same cwd and default config discovery as the deployment script.
  process.chdir(root)
  const { rawConfig, configPath } = experimental_readRawConfig({})
  if (configPath !== join(root, configs[0] ?? '')) {
    throw new Error(`Wrangler must use the root config directly; resolved to ${configPath}`)
  }
  const sections: [string, object][] = [['root', rawConfig], ...Object.entries(rawConfig.env ?? {})]
  for (const [location, section] of sections) {
    if (section !== rawConfig && 'main' in section && section.main !== rawConfig.main) {
      throw new Error(`Wrangler config ${location} must use the root Worker entry`)
    }
    const declared = blockedOptions.filter((key) => Object.hasOwn(section, key))
    if (declared.length) {
      throw new Error(
        `Wrangler config ${location} declares unsupported bundling settings: ${declared.join(', ')}`,
      )
    }
  }
  const config = unstable_readConfig({})
  if (!config.main) throw new Error('Wrangler has no Worker entry point')
  temporary = mkdtempSync(join(tmpdir(), 'forge-worker-scope-'))
  const outdir = join(temporary, 'out')
  const metafile = join(temporary, 'meta.json')
  const outfile = join(temporary, 'upload')
  const snapshot = join(temporary, 'output-hashes.json')
  // Wrangler requires Node.js; its launcher spawns the real CLI in a separate Node process.
  const result = spawnSync(
    'node',
    [wrangler, 'deploy', '--dry-run', '--outdir', outdir, '--metafile', metafile, '--outfile', outfile],
    {
      cwd: root,
      env: {
        ...process.env,
        NODE_OPTIONS: `--import=${capture.href}`,
        WRANGLER_SEND_METRICS: 'false',
        FORGE_SCOPE_METAFILE: metafile,
        FORGE_SCOPE_SNAPSHOT: snapshot,
      },
      encoding: 'utf8',
    },
  )
  if (result.status !== 0) {
    throw new Error(result.error?.message || result.stderr.trim() || 'Wrangler dry run failed')
  }
  const { inputs, outputs }: { inputs: object; outputs: Record<string, { entryPoint?: string }> } =
    JSON.parse(readFileSync(metafile, 'utf8'))
  if (!Object.keys(inputs).length || !Object.keys(outputs).length) {
    throw new Error('Wrangler metafile did not contain a Worker bundle')
  }
  const bundled = new Set(Object.keys(inputs).map((path) => relative(root, resolve(root, path))))
  const generated = new Set(Object.keys(outputs).map((path) => relative(outdir, resolve(root, path))))
  const hashes: Record<string, string> = JSON.parse(readFileSync(snapshot, 'utf8'))
  const { main, parts } = uploadParts(outfile, outdir)
  const outputPath = (path: string) => relative(outdir, resolve(root, path))
  const isEntry = Object.entries(outputs).some(
    ([path, output]) => output.entryPoint && outputPath(path) === main,
  )
  if (!isEntry || !parts.has(main)) {
    throw new Error(`Wrangler upload main module is not an esbuild output: ${main}`)
  }
  for (const output of Object.keys(outputs)) {
    const path = outputPath(output)
    const uploaded = parts.get(path)
    // Wrangler remaps sourcemaps for upload; compare their on-disk copy only.
    const compareUpload = uploaded && (path === main || uploaded.type !== 'application/source-map')
    if (
      digest(readFileSync(join(outdir, path))) !== hashes[output] ||
      (compareUpload && digest(uploaded.bytes) !== hashes[output])
    ) {
      throw new Error(`Wrangler emitted bytes different from the esbuild output: ${path}`)
    }
  }
  const emitted = new Set([
    ...readdirSync(outdir, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => relative(outdir, join(entry.parentPath, entry.name))),
    ...parts.keys(),
  ])
  const moduleRoot = config.base_dir ?? dirname(config.main)
  const attachedCode = new Set<string>()
  for (const path of emitted) {
    if (path === '..' || path.startsWith('../')) {
      throw new Error(`Wrangler emitted a module outside its output directory: ${path}`)
    }
    if (generated.has(path) || (path === 'README.md' && !parts.has(path))) continue
    // Wrangler can attach a module without esbuild visiting it. Use the native
    // upload MIME type so an executable can't opt out by using a data extension.
    if (dataTypes.has(parts.get(path)?.type ?? '')) continue
    const origin = resolve(moduleRoot, path)
    if (
      !lstatSync(origin, { throwIfNoEntry: false })?.isFile() ||
      !readFileSync(origin).equals(readFileSync(join(outdir, path)))
    ) {
      throw new Error(`cannot identify the first-party source for emitted module ${path}`)
    }
    const source = relative(root, origin)
    attachedCode.add(source)
    bundled.add(source)
  }
  const paths = worktreePaths()
  const knip: { project: string[]; ignore?: string[] } = JSON.parse(
    readFileSync(join(root, 'knip.jsonc'), 'utf8'),
  )
  const omitted = [...bundled]
    .filter((path) => !path.startsWith('node_modules/'))
    .filter(
      (path) =>
        !paths.has(path) ||
        !lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile() ||
        ((attachedCode.has(path) || !path.endsWith('.json')) &&
          (!inLengthScope(path) ||
            !inCoverageScope(path) ||
            !knip.project.some((pattern) => matchesGlob(path, pattern)) ||
            knip.ignore?.some((pattern) => matchesGlob(path, pattern)))),
    )
    .sort()
  if (omitted.length) {
    for (const path of omitted) {
      console.error(`check-worker-scope: ${path} is bundled but outside file-length, coverage or Knip scope`)
    }
    process.exitCode = 1
  } else {
    console.log('check-worker-scope: all bundled first-party inputs are in scope')
  }
} catch (error) {
  console.error(`check-worker-scope: ${(error as Error).message}`)
  process.exitCode = 1
} finally {
  if (temporary) rmSync(temporary, { recursive: true, force: true })
}
