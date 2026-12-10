import { raw } from 'hono/html'
import type { Runtime } from '../config'
import { ArtefactError } from '../core/artefact-error'
import { type ArtefactHead, liveHead } from '../core/artefact-head'
import { readBoundSession } from '../core/handoffs'
import { entryUrl, revisionEntry } from '../core/revision-entry'
import { readCookie } from '../http'
import { messages } from '../i18n'
import { guestScript, guestScriptSource } from '../reading-room/guest-script'
import { framedSlug, guestPrefix, roomPath } from '../reading-room/paths'
import { readSessionCookie } from './handoff'
import { readHeaders } from './headers'
import { notFound } from './pages'

const guestStyle = 'html,body,main{height:100%;margin:0}iframe{display:block;width:100%;height:100%;border:0}'
const styleSource = "'sha256-g8Jdihs+VhNuIgFAEyIi8B5TVnchwalFhf8RQhNCdGQ='"

export async function guest(request: Request, pathname: string, runtime: Runtime, head: boolean) {
  const { config, env } = runtime
  const slug = framedSlug(pathname, guestPrefix)
  if (!slug) return notFound(config, head)
  const session = await readBoundSession(runtime, readCookie(request, readSessionCookie), Date.now())
  if (!session?.fresh || session.member.status !== 'active') return notFound(config, head)
  let artefact: ArtefactHead
  try {
    artefact = await liveHead(env.DB, session.member, slug, 'reader')
  } catch (error) {
    if (error instanceof ArtefactError && error.code === 'not_found') return notFound(config, head)
    throw error
  }
  const path = await revisionEntry(env.DB, artefact.id, artefact.revision, { cache: false })
  if (!path) return notFound(config, head)

  const presenting = new URL(request.url).searchParams.get('presenting')
  const title = messages(config).read.openRoom
  const headers = readHeaders()
  const scriptSource = await guestScriptSource()
  headers.set('Content-Type', 'text/html; charset=utf-8')
  headers.set('Content-Language', config.locale)
  headers.set(
    'Content-Security-Policy',
    `default-src 'none'; script-src ${scriptSource}; style-src ${styleSource}; frame-src 'self'; frame-ancestors ${config.manageOrigin}; base-uri 'none'; form-action 'none'`,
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
                data-revision={artefact.revision}
                data-presenting={presenting === '1' || presenting === 'preview' ? presenting : undefined}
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
              <script>{raw(guestScript)}</script>
            </body>
          </html>
        )}`,
    { headers },
  )
}
