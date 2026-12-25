import { env } from 'cloudflare:test'
import { Buffer } from 'node:buffer'
import { it } from 'vitest'
import { setupStorage } from '../http'
import { setupOidc } from '../oidc'
import type { Command, Reply } from './protocol'
import { scenario } from './scenario'

setupStorage()
setupOidc()

// Only the visual project starts this loop. Each POST answers the previous command
// and waits for the next one, keeping a single isolated Worker fixture alive.
it('serves the browser journey', async () => {
  const port = (env as typeof env & { VISUAL_PORT: number }).VISUAL_PORT
  const exchange = fetch.bind(globalThis) // before the test identity provider installs its fetch handler
  const forge = await scenario()
  let reply: Reply | null = null
  for (;;) {
    const response = await exchange(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      body: JSON.stringify(reply),
    })
    const command = await response.json<Command>()
    if (command.op === 'stop') break
    if (command.op === 'seed') {
      await forge.seed(command.sample)
      reply = null
      continue
    }
    if (command.op === 'first-use') {
      await forge.firstUse(command.identity)
      reply = null
      continue
    }
    if (command.op === 'tool') {
      // The owner's MCP result, as JSON text rather than an HTTP body.
      const value: unknown = await forge.tool(command.name, command.args, command.agent)
      reply = { status: 200, headers: {}, body: JSON.stringify(value) }
      continue
    }
    if (command.op === 'confirm-first-publish') {
      await forge.confirmFirstPublish()
      reply = null
      continue
    }
    if (command.op === 'withdraw') {
      await forge.withdraw(command.slug)
      reply = null
      continue
    }
    if (command.op === 'publish') {
      await forge.publish(command.slug, command.html, command.expectedRevision)
      reply = null
      continue
    }
    const { mode, url, method, headers, body } = command
    const result = await forge.request(mode, new URL(url), { method, headers, body })
    const outgoing: Reply['headers'] = Object.fromEntries(result.headers)
    delete outgoing['set-cookie']
    // Otherwise the test Browser jars, not Chromium, carry the two origins' synthetic cookies.
    const cookies = result.headers.getSetCookie()
    if (mode === 'delegated' && cookies.length > 0) outgoing['set-cookie'] = cookies
    reply = {
      status: result.status,
      headers: outgoing,
      body: Buffer.from(await result.arrayBuffer()).toString('base64'),
    }
  }
})
