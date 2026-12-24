import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { json, text } from 'node:stream/consumers'
import { test as base, expect } from '@playwright/test'
import { type Agent, type Command, httpsPort, type Mode, type Reply } from './protocol'

export const manage = 'https://manage.forge.example'
export const read = 'https://read.forge.example'

type Forge = {
  seed(options?: { longTitle?: boolean }): Promise<void>
  demo(
    sample:
      | 'demo'
      | 'showcase'
      | 'facets'
      | 'paginated'
      | 'bindings'
      | 'delegated'
      | 'delegated-admin'
      | 'delegated-opening'
      | 'delegated-member'
      | 'delegated-outage'
      | 'contextual'
      | 'contextual-withdrawn'
      | 'contextual-none'
      | 'contextual-outage'
      | 'contextual-owner'
      | 'contextual-detached'
      | 'contextual-admin'
      | 'contextual-sharing'
      | 'contextual-reduced'
      | 'inherited'
      | 'inherited-admin'
      | 'sharing',
  ): Promise<void>
  firstUse(identity: 'publisher' | 'reader'): Promise<void>
  confirmFirstPublish(): Promise<void>
  tool(name: string, args: object, agent?: Agent): Promise<unknown>
  /** Removes internal read access from a seeded artefact; the owner keeps it. */
  withdraw(slug: string): Promise<void>
  publish(slug: string, html: string, expectedRevision: number): Promise<void>
  mode(value: Mode, options?: { metadata: boolean }): void
}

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
  forge: async ({ page }, use) => {
    await page.context().route(
      (url) => url.origin !== manage && url.origin !== read,
      (route) => route.abort(),
    )
    // Serve both origins over loopback. Chromium handles redirects, cancellation
    // and Fetch Metadata as it would on the deployed pages.
    const pem = execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-noenc',
        '-subj',
        '/CN=*.forge.example',
        '-keyout',
        '-',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    )
    const worker = await startWorker()
    let mode: Mode = 'default'
    let metadata = true
    const server = createHttpsServer({ key: pem, cert: pem }, async (request, response) => {
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(request.headers)) {
        if (!metadata && request.headers.host === new URL(read).host && name.startsWith('sec-fetch-'))
          continue
        // Delegated openings depend on what Chromium itself stores and sends.
        if (typeof value === 'string' && (name !== 'cookie' || mode === 'delegated')) headers[name] = value
      }
      const origin = `https://${headers.host}`
      if (origin !== manage && origin !== read) {
        response.writeHead(421).end()
        return
      }
      const result = await worker.send({
        op: 'request',
        mode,
        url: `${origin}${request.url}`,
        method: request.method ?? 'GET',
        headers,
        body: request.method === 'POST' ? await text(request) : null,
      })
      if (!result) throw new Error('No Worker reply for browser request')
      response.writeHead(result.status, result.headers)
      response.end(Buffer.from(result.body, 'base64'))
    })
    try {
      server.listen(httpsPort, '127.0.0.1')
      await once(server, 'listening')
      await use({
        async seed(options) {
          await worker.send({ op: 'seed', sample: options?.longTitle ? 'long-title' : 'references' })
        },
        async demo(sample) {
          await worker.send({ op: 'seed', sample })
        },
        async firstUse(identity) {
          await worker.send({ op: 'first-use', identity })
        },
        async confirmFirstPublish() {
          await worker.send({ op: 'confirm-first-publish' })
        },
        async tool(name, args, agent) {
          const reply = await worker.send({ op: 'tool', name, args, agent })
          if (!reply) throw new Error(`No MCP result for ${name}`)
          return JSON.parse(reply.body)
        },
        async withdraw(slug) {
          await worker.send({ op: 'withdraw', slug })
        },
        async publish(slug, html, expectedRevision) {
          await worker.send({ op: 'publish', slug, html, expectedRevision })
        },
        mode(value, options) {
          mode = value
          metadata = options?.metadata ?? true
        },
      })
      if (!page.isClosed()) expect(await page.pageErrors()).toEqual([])
    } finally {
      server.close()
      server.closeAllConnections()
      await worker.stop()
    }
  },
})
