import type { Runtime } from '../config'
import { recordShareVisit } from '../core/share-usage'
import { classifyVisit } from '../core/visits'
import { isDocumentNavigation } from '../http'

// A navigation to a document, or a download (`Sec-Fetch-Dest: empty`); never a frame, subresource or prefetch.
function isVisitNavigation(request: Request): boolean {
  if (request.headers.has('Sec-Purpose')) return false
  const download =
    request.method === 'GET' &&
    request.headers.get('Sec-Fetch-Mode') === 'navigate' &&
    request.headers.get('Sec-Fetch-Dest') === 'empty'
  return download || isDocumentNavigation(request)
}

const previewAgent =
  /^WhatsApp\/|\b(?:facebookexternalhit|Facebot|LinkedInBot|Slackbot-LinkExpanding|Discordbot|TelegramBot|SkypeUriPreview|Twitterbot)\b/i

/** A share file answered with its bytes (200 or 206) to a visit navigation counts once, except preview fetches of its HTML entry. */
export function countShareVisit(
  { env }: Runtime,
  ctx: ExecutionContext,
  id: string,
  request: Request,
  response: Response,
  isEntry: boolean,
) {
  if (response.status !== 200 && response.status !== 206) return
  if (isEntry && request.method === 'GET' && previewAgent.test(request.headers.get('User-Agent') ?? ''))
    return
  if (isVisitNavigation(request)) recordShareVisit(env.DB, ctx, id, classifyVisit(request))
}
