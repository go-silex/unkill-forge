import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { json } from 'node:stream/consumers'
import { test as base } from '@playwright/test'
import type { Command, Mode, Reply } from './protocol'

export const manage = 'https://manage.forge.example'
export const read = 'https://read.forge.example'

type Forge = { seed(): Promise<void>; mode(value: Mode): void }

// workerd can send requests to the test process but cannot listen on a host port.
// Serialize concurrent browser requests through its single outstanding POST.
async function startWorker() {
  type Turn = { response: ServerResponse; reply: Reply | null }
  let ready = Promise.withResolvers<Turn>()
  const server = createServer(async (req, response) => {
    ready.resolve({ response, reply: (await json(req)) as Reply | null })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a local TCP listener')
  const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'test/visual/worker.ts'], {
    env: { ...process.env, FORGE_VISUAL_PORT: String(address.port) },
    stdio: 'inherit',
  })
  const exited = once(child, 'exit').then(([code]) => {
    if (code !== 0) ready.reject(new Error(`Worker fixture exited with ${code}; see Vitest output`))
    return code
  })
  let next = ready.promise
  function send(command: Exclude<Command, { op: 'stop' }>) {
    next = next.then(({ response }) => {
      ready = Promise.withResolvers<Turn>()
      response.end(JSON.stringify(command))
      return ready.promise
    })
    return next.then(({ reply }) => reply)
  }
  async function stop() {
    try {
      const { response } = await next
      response.end(JSON.stringify({ op: 'stop' }))
      if ((await exited) !== 0) throw new Error('Worker fixture failed')
    } finally {
      server.close()
      if (child.exitCode === null) child.kill()
    }
  }
  return { send, stop }
}

export const test = base.extend<{ forge: Forge }>({
  forge: async ({ context, page }, use) => {
    // Playwright routes only see the first URL in a redirect chain. The room
    // navigates Manage → Read → Manage; serve every hop to Chromium itself.
    const client = await context.newCDPSession(page)
    const { frameTree } = await client.send('Page.getFrameTree')
    const worker = await startWorker()
    const origins = new Map<string, string>()
    let mode: Mode = 'default'
    try {
      client.on('Fetch.requestPaused', async ({ requestId, request, resourceType, frameId }) => {
        const { url, method, postData } = request
        const { origin } = new URL(url)
        if (origin !== manage && origin !== read) throw new Error(`Unexpected browser origin: ${origin}`)
        const headers = new Headers(request.headers)
        headers.delete('cookie')
        // Chromium can omit fetch metadata on intercepted requests.
        if (resourceType === 'Document') {
          origins.set(frameId, origin)
          headers.set('Sec-Fetch-Mode', 'navigate')
          headers.set('Sec-Fetch-Dest', frameId === frameTree.frame.id ? 'document' : 'iframe')
        } else if (resourceType === 'Image') {
          headers.set('Sec-Fetch-Dest', 'image')
          headers.set('Sec-Fetch-Site', origins.get(frameId) === origin ? 'same-origin' : 'cross-origin')
        }
        const result = await worker.send({
          op: 'request',
          mode,
          url,
          method,
          headers: Object.fromEntries(headers),
          body: postData ?? null,
        })
        if (!result) throw new Error('No Worker reply for browser request')
        await client.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: result.status,
          responseHeaders: Object.entries(result.headers).map(([name, value]) => ({ name, value })),
          body: result.body,
        })
      })
      await client.send('Fetch.enable')
      await use({
        async seed() {
          await worker.send({ op: 'seed' })
        },
        mode(value) {
          mode = value
        },
      })
    } finally {
      await client.detach()
      await worker.stop()
    }
  },
})
