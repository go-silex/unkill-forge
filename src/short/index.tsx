import { AccessCard } from '../access-card'
import { brandAsset } from '../brand'
import type { Config, Runtime } from '../config'
import { recordShortLinkVisit, resolveShortLink } from '../core/short-redirect'
import { classifyVisit } from '../core/visits'
import { messages } from '../i18n'
import { documentResponse } from '../read/pages'

const referrerPolicy = 'strict-origin-when-cross-origin'

function parameterName(pair: string) {
  const name = pair.split('=', 1)[0]
  try {
    return decodeURIComponent(name.replaceAll('+', ' '))
  } catch {
    return name
  }
}

// Incoming parameters replace target parameters of the same name; both keep their encoding.
function forwardQuery(target: string, search: string) {
  const incoming = search.slice(1).split('&').filter(Boolean)
  if (incoming.length === 0) return target
  const hashAt = target.indexOf('#')
  const base = hashAt < 0 ? target : target.slice(0, hashAt)
  const queryAt = base.indexOf('?')
  const names = new Set(incoming.map(parameterName))
  const kept =
    queryAt < 0
      ? []
      : base
          .slice(queryAt + 1)
          .split('&')
          .filter((pair) => pair && !names.has(parameterName(pair)))
  return `${queryAt < 0 ? base : base.slice(0, queryAt)}?${[...kept, ...incoming].join('&')}${hashAt < 0 ? '' : target.slice(hashAt)}`
}

function card(config: Config, status: 404 | 410, head: boolean) {
  const t = messages(config).short
  const response = documentResponse(
    config,
    <AccessCard
      config={config}
      variant="error"
      status={status}
      title={status === 404 ? t.notFound : t.expired}
      lead={status === 404 ? t.notFoundLead : t.expiredLead}
    />,
    head,
    status,
  )
  response.headers.set('Referrer-Policy', referrerPolicy)
  return response
}

export async function shortHost(request: Request, url: URL, runtime: Runtime, ctx: ExecutionContext) {
  const { config } = runtime
  const asset = brandAsset(request.method, url.pathname, config)
  if (asset) return asset
  const head = request.method === 'HEAD'
  if (request.method !== 'GET' && !head) return card(config, 404, false)
  // Codes match the path as sent: no dot-segment resolution or percent-decoding.
  const path = request.url.slice(url.origin.length).split(/[?#]/, 1)[0]
  const target = await resolveShortLink(runtime, path.slice(1))
  if (target.kind !== 'redirect') return card(config, target.kind === 'expired' ? 410 : 404, head)
  if (!head) {
    ctx.waitUntil(
      recordShortLinkVisit(runtime.env.DB, target.id, classifyVisit(request), Date.now()).catch(() =>
        console.error('Short-link visit not recorded'),
      ),
    )
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: forwardQuery(target.location, url.search),
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': referrerPolicy,
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    },
  })
}
