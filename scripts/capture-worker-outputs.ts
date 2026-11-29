// Node.js loads this module through NODE_OPTIONS=--import into Wrangler's Node.js process
// (see check-worker-scope.ts), so it uses only erasable TypeScript and Node APIs.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { resolve } from 'node:path'

const metafile = process.env.FORGE_SCOPE_METAFILE
const snapshot = process.env.FORGE_SCOPE_SNAPSHOT
const writeFileSync = fs.writeFileSync
const writeFile = fs.promises.writeFile
const generated = new Set<string>()

// Pinned Wrangler writes the metafile after esbuild and before copying its
// separately collected modules. Capture the exact bytes at that boundary.
fs.writeFileSync = (...args: Parameters<typeof writeFileSync>) => {
  const result = writeFileSync(...args)
  const [path, content] = args
  if (path === metafile && snapshot) {
    const { outputs }: { outputs: Record<string, { bytes: number }> } = JSON.parse(String(content))
    const hashes = Object.entries(outputs).map(([output, { bytes }]) => {
      const absolute = resolve(output)
      const content = fs.readFileSync(absolute)
      if (content.length !== bytes) throw new Error(`esbuild output size mismatch: ${output}`)
      generated.add(absolute)
      return [output, createHash('sha256').update(content).digest('hex')]
    })
    writeFileSync(snapshot, JSON.stringify(Object.fromEntries(hashes)), { flag: 'wx' })
  }
  return result
}
fs.promises.writeFile = (...args: Parameters<typeof writeFile>) => {
  const [path] = args
  if (typeof path === 'string' && generated.has(resolve(path))) {
    throw new Error(`Wrangler attachment collides with esbuild output: ${path}`)
  }
  return writeFile(...args)
}
syncBuiltinESMExports()
