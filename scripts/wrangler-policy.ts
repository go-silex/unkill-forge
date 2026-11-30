import type { Unstable_RawConfig } from 'wrangler'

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

// One problem per Wrangler section (the root or a named environment) that declares a refused key.
export function blockedSettings(rawConfig: Unstable_RawConfig): string[] {
  const sections: [string, object][] = [['root', rawConfig], ...Object.entries(rawConfig.env ?? {})]
  return sections.flatMap(([location, section]) => {
    const declared = blockedOptions.filter((key) => Object.hasOwn(section, key))
    return declared.length
      ? [`Wrangler config ${location} declares unsupported bundling settings: ${declared.join(', ')}`]
      : []
  })
}
