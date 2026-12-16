import type { Provider, Runtime } from '../../config'
import { validDirectoryKey } from '../../core/directory-groups'
import { isDirectoryDotSegment, validDirectorySubject } from '../../core/directory-keys'
import { directoryTokenPattern } from '../../directory-token'
import { directoryRead } from './reads'
import { directoryError } from './responses'
import { directoryWrite } from './writes'

const prefix = '/api/directory'
const encoder = new TextEncoder()

export function isDirectoryPath(path: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

export function directoryNotFound(): Response {
  return directoryError(404, 'not_found', 'Directory resource not found')
}

async function authorized(request: Request, provider: Provider): Promise<boolean> {
  const token = /^Bearer +(.+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1]
  if (!token || !directoryTokenPattern.test(token) || !provider.directoryToken) return false
  const digest = (value: string) => crypto.subtle.digest('SHA-256', encoder.encode(value))
  const [presented, current, previous] = await Promise.all([
    digest(token),
    digest(provider.directoryToken),
    provider.directoryTokenPrevious && digest(provider.directoryTokenPrevious),
  ])
  const currentMatch = crypto.subtle.timingSafeEqual(presented, current)
  const previousMatch = previous && crypto.subtle.timingSafeEqual(presented, previous)
  return currentMatch || previousMatch === true
}

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

export async function directoryFetch(
  request: Request,
  url: URL,
  { config, env }: Runtime,
): Promise<Response> {
  const segments = url.pathname.slice(prefix.length + 1).split('/')
  const [rawProvider, resource, first, second, relation] = segments
  const source = decode(rawProvider)
  const provider = config.providers.find((p) => p.id === source && p.type === 'oidc' && p.directorySync)
  if (!provider) return directoryNotFound()
  try {
    if (!(await authorized(request, provider)))
      return directoryError(401, 'unauthorized', 'Missing or invalid directory bearer token')

    const method = request.method
    const db = env.DB
    if (method === 'GET' && segments.length === 2 && (resource === 'members' || resource === 'groups'))
      return await directoryRead(db, provider.id, url.searchParams, resource)

    if (
      resource === 'members' &&
      method === 'PUT' &&
      (segments.length === 3 || (segments.length === 4 && second === 'groups'))
    ) {
      const subject = decode(first)
      if (subject === null || !validDirectorySubject(subject))
        return directoryError(400, 'invalid_input', 'Invalid member subject')
      const target = segments.length === 3 ? { member: subject } : { memberGroups: subject }
      return await directoryWrite(request, db, provider.id, target)
    }

    const membership = segments.length === 5 && relation === 'members'
    if (
      resource === 'groups' &&
      ((method === 'PUT' && segments.length === 4) || (membership && (method === 'GET' || method === 'PUT')))
    ) {
      const key = { source: provider.id, externalType: decode(first) ?? '', externalId: decode(second) ?? '' }
      if (isDirectoryDotSegment(key.externalId) || !validDirectoryKey(key))
        return directoryError(400, 'invalid_input', 'Invalid group binding')
      if (method === 'GET') return await directoryRead(db, provider.id, url.searchParams, key)
      return await directoryWrite(
        request,
        db,
        provider.id,
        membership ? { groupMembers: key } : { group: key },
      )
    }
    return directoryNotFound()
  } catch (error) {
    console.error('Directory request failed', error instanceof Error ? error.name : 'unknown')
    return directoryError(503, 'unavailable', 'Directory service unavailable')
  }
}
