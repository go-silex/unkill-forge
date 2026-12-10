import { expect, test } from 'bun:test'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('reading-room freshness rejects missing bundles and a change to an imported source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-room-build-'))
  try {
    const tooling = join(root, 'scripts')
    const browser = join(root, 'src/reading-room/browser')
    const generator = join(tooling, 'build-reading-room.ts')
    const output = join(root, 'src/reading-room/generated/inline-scripts.json')
    const dependency = join(browser, 'title.ts')
    await mkdir(tooling)
    await mkdir(browser, { recursive: true })
    await copyFile(new URL('./build-reading-room.ts', import.meta.url), generator)
    for (const name of ['audience', 'guest', 'panel', 'presenter', 'room']) {
      await writeFile(
        join(browser, `${name}.ts`),
        "import { title } from './title'\ndocument.title = title\n",
      )
    }
    await writeFile(dependency, "export const title = 'Before'\n")
    const run = (...args: string[]) => Bun.spawnSync([process.execPath, generator, ...args], { cwd: root })

    expect(run('--check').exitCode).toBe(1)
    expect(run().exitCode).toBe(0)
    const original = await readFile(output, 'utf8')
    expect(run('--check').exitCode).toBe(0)
    expect(run().exitCode).toBe(0)
    expect(await readFile(output, 'utf8')).toBe(original)

    await writeFile(dependency, "export const title = 'After'\n")
    const stale = run('--check')
    expect(stale.exitCode).toBe(1)
    expect(stale.stderr.toString()).toContain('Run bun run build:reading-room')
    expect(await readFile(output, 'utf8')).toBe(original)
    expect(run().exitCode).toBe(0)
    expect(run('--check').exitCode).toBe(0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
