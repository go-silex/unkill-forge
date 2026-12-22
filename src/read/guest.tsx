import { raw } from 'hono/html'
import type { Runtime } from '../config'
import { ArtefactError } from '../core/artefact-error'
import { type ArtefactHead, arrivalId, liveHead } from '../core/artefact-head'
import { readBoundSession } from '../core/handoffs'
import type { BrowserSession } from '../core/index'
import { decideRead } from '../core/openings'
import { entryUrl, revisionEntry } from '../core/revision-entry'
import { readCookie } from '../http'
import { messages } from '../i18n'
import inlineScripts from '../reading-room/generated/inline-scripts.json'
import { framedSlug, guestPrefix, roomPath } from '../reading-room/paths'
import { readSessionCookie } from './handoff'
import { readHeaders } from './headers'
import { openingRefusal } from './opening'
import { notFound } from './pages'

const guestStyle = 'html,body,main{height:100%;margin:0}iframe{display:block;width:100%;height:100%;border:0}'
const styleSource = "'sha256-g8Jdihs+VhNuIgFAEyIi8B5TVnchwalFhf8RQhNCdGQ='"

// The entry of the document to frame. The frame loads it as any navigation does, with its own check.
async function framedEntry(runtime: Runtime, session: BrowserSession, slug: string) {
  const { config, env } = runtime
  const entry = async (db: D1Database, { id, revision }: ArtefactHead) => {
    const path = await revisionEntry(db, id, revision, { cache: false })
    return path === null ? null : { path, revision }
  }
  if (config.authority.mode === 'delegated') {
    const document = { slug, id: await arrivalId(env.DB, slug) }
    return decideRead(runtime, session, 'read.room', document, entry)
  }
  return entry(env.DB, await liveHead(env.DB, session.member, slug, 'reader'))
}

export async function guest(request: Request, pathname: string, runtime: Runtime, head: boolean) {
  const { config } = runtime
  const delegated = config.authority.mode === 'delegated'
  const slug = framedSlug(pathname, guestPrefix)
  if (!slug) return notFound(config, head)
  const current = await readBoundSession(runtime, readCookie(request, readSessionCookie), Date.now())
  if (!current?.fresh || (!delegated && current.session.member.status !== 'active'))
    return notFound(config, head)
  let entry: Awaited<ReturnType<typeof framedEntry>>
  try {
    entry = await framedEntry(runtime, current.session, slug)
  } catch (error) {
    if (delegated) return openingRefusal(runtime, error, head)
    if (error instanceof ArtefactError && error.code === 'not_found') return notFound(config, head)
    throw error
  }
  if (!entry) return notFound(config, head)
  const { path, revision } = entry

  const title = messages(config).read.openRoom
  const headers = readHeaders()
  headers.set('Content-Type', 'text/html; charset=utf-8')
  headers.set('Content-Language', config.locale)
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
                <iframe
                  id="forge-guest-artefact"
                  src={entryUrl(config.readOrigin, slug, path)}
                  title={slug}
                />
              </template>
              <script>{raw(inlineScripts.guest.code)}</script>
            </body>
          </html>
        )}`,
    { headers },
  )
}
