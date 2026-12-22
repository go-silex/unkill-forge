import { raw } from 'hono/html'
import type { Runtime } from '../config'
import { ArtefactError } from '../core/artefact-error'
import { arrivalId, liveHead } from '../core/artefact-head'
import { readBoundSession } from '../core/handoffs'
import type { BrowserSession } from '../core/index'
import { openArtefact } from '../core/openings'
import { entryUrl, revisionEntry } from '../core/revision-entry'
import { readCookie } from '../http'
import { messages } from '../i18n'
import inlineScripts from '../reading-room/generated/inline-scripts.json'
import { framedSlug, guestPrefix, roomPath } from '../reading-room/paths'
import { readSessionCookie } from './handoff'
import { readHeaders } from './headers'
import { openingNavigation, openingRefusal } from './opening'
import { notFound } from './pages'

const guestStyle = 'html,body,main{height:100%;margin:0}iframe{display:block;width:100%;height:100%;border:0}'
const styleSource = "'sha256-g8Jdihs+VhNuIgFAEyIi8B5TVnchwalFhf8RQhNCdGQ='"

type FramedEntry = { path: string; revision: number; src: string; cookie?: string }

// The revision the frame shows and its address. Delegated, the guest page and the document it frames
// are one opening: one decision, one revision, and a cookie for the frame's first load.
async function framedEntry(
  runtime: Runtime,
  session: BrowserSession,
  slug: string,
): Promise<FramedEntry | null> {
  const { config, env } = runtime
  if (config.authority.mode === 'delegated') {
    const document = { slug, id: await arrivalId(env.DB, slug) }
    const { opening, resolved: path } = await openArtefact(
      runtime,
      session,
      'read.room',
      document,
      (db, { id, revision }) => revisionEntry(db, id, revision, { cache: false }),
    )
    if (!path) return null
    const canonical = new URL(entryUrl(config.readOrigin, slug, path)).pathname
    const { pathname, cookie } = await openingNavigation(runtime, opening, canonical)
    return { path, revision: opening.revision, src: config.readOrigin + pathname, cookie }
  }
  const { id, revision } = await liveHead(env.DB, session.member, slug, 'reader')
  const path = await revisionEntry(env.DB, id, revision, { cache: false })
  return path ? { path, revision, src: entryUrl(config.readOrigin, slug, path) } : null
}

export async function guest(request: Request, pathname: string, runtime: Runtime, head: boolean) {
  const { config } = runtime
  const delegated = config.authority.mode === 'delegated'
  const slug = framedSlug(pathname, guestPrefix)
  if (!slug) return notFound(config, head)
  const current = await readBoundSession(runtime, readCookie(request, readSessionCookie), Date.now())
  if (!current?.fresh || (!delegated && current.session.member.status !== 'active'))
    return notFound(config, head)
  let entry: FramedEntry | null
  try {
    entry = await framedEntry(runtime, current.session, slug)
  } catch (error) {
    if (delegated) return openingRefusal(runtime, error, head)
    if (error instanceof ArtefactError && error.code === 'not_found') return notFound(config, head)
    throw error
  }
  if (!entry) return notFound(config, head)
  const { path, revision, src, cookie } = entry

  const title = messages(config).read.openRoom
  const headers = readHeaders()
  headers.set('Content-Type', 'text/html; charset=utf-8')
  headers.set('Content-Language', config.locale)
  if (cookie) headers.set('Set-Cookie', cookie)
  headers.set(
    'Content-Security-Policy',
    `default-src 'none'; script-src ${inlineScripts.guest.hash}; style-src ${styleSource}; frame-src 'self'; frame-ancestors ${config.manageOrigin}; base-uri 'none'; form-action 'none'`,
  )
  return new Response(
    head
      ? null
      : `<!doctype html>${(
          <html lang={config.locale}>
            <head>
              <meta charset="utf-8" />
              <meta name="viewport" content="width=device-width, initial-scale=1" />
              <title>{title}</title>
              <style>{raw(guestStyle)}</style>
            </head>
            <body>
              <main
                id="forge-guest"
                data-manage-origin={config.manageOrigin}
                data-path={path}
                data-revision={revision}
                data-slide-classes={config.slideCurrentClasses.join(',')}
              >
                <a href={`${config.manageOrigin}${roomPath(slug)}`}>{title}</a>
              </main>
              <template id="forge-guest-frame">
                <iframe id="forge-guest-artefact" src={src} title={slug} />
              </template>
              <script>{raw(inlineScripts.guest.code)}</script>
            </body>
          </html>
        )}`,
    { headers },
  )
}
