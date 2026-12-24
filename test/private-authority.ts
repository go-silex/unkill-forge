import { WorkerEntrypoint } from 'cloudflare:workers'
import type { Policy } from './inherited-interop'
import { answer, type Query } from './synthetic-application'

// A synthetic provider Worker for the private channel of contract version 3. `vitest.config.ts` runs it beside
// Forge, as a second Worker with its own global scope. It is a test counterpart, not part of Forge and not a
// provider to deploy.
const installed = { origin: 'https://example-authority.invalid', instance: 'forge-inherited-example' }

export type Fault = 'late' | 'late body' | 'redirect' | 'throw' | 'not JSON' | 'server error'
let policy: Policy = { people: {}, groups: {} }
let fault: Fault | undefined
let received = 0
let lookups: string[] = []

// The capability is what the platform attached to the binding: exactly one prop, the known instance.
function holdsCapability(props: unknown) {
  if (typeof props !== 'object' || props === null) return false
  const entries = Object.entries(props)
  return entries.length === 1 && entries[0][0] === 'instance' && entries[0][1] === installed.instance
}

const refusal = () => Response.json({ error: { class: 'forbidden' } }, { status: 403 })

export class ForgeAuthority extends WorkerEntrypoint {
  async fetch(request: Request) {
    received++
    const { origin, pathname } = new URL(request.url)
    if (!holdsCapability(this.ctx.props) || origin !== installed.origin) return refusal()
    const query = await request.json<Query>()
    if (query.instance !== installed.instance) return refusal()
    lookups.push(pathname)
    const { status = 200, body } = answer(policy, pathname, query)
    const text = JSON.stringify(body)
    // Every fault but 'throw' and 'not JSON' carries a complete valid answer, which must still not be used.
    switch (fault) {
      case 'late':
        await scheduler.wait(2500)
        break
      case 'late body': {
        const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
        this.ctx.waitUntil(
          (async () => {
            const writer = writable.getWriter()
            const bytes = new TextEncoder().encode(text)
            await writer.write(bytes.slice(0, 10))
            await scheduler.wait(2500)
            await writer.write(bytes.slice(10))
            await writer.close()
          })().catch(() => {}),
        )
        return new Response(readable, { status })
      }
      case 'redirect':
        return new Response(text, { status: 307, headers: { location: `${installed.origin}${pathname}` } })
      case 'throw':
        throw new Error('Synthetic transport failure')
      case 'not JSON':
        return new Response('<p>Not an answer</p>')
      case 'server error':
        return new Response(text, { status: 500 })
    }
    return new Response(text, { status })
  }
}

// How a test sets the counterpart and reads what reached it.
export class Bench extends WorkerEntrypoint {
  commit(next: Policy, failing?: Fault) {
    policy = next
    fault = failing
    received = 0
    lookups = []
  }
  observed() {
    return { received, lookups }
  }
}

// Public ingress: it holds no route to the private entrypoint.
export default {
  fetch: () => new Response(null, { status: 404 }),
}
