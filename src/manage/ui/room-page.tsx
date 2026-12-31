import { html, raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import { brandMark } from '../../brand'
import type { Runtime } from '../../config'
import type { BrowserSession } from '../../core'
import { type Actor, isDelegated } from '../../core/actor-projection'
import { liveHead } from '../../core/artefact-head'
import { type DocumentReaders, documentReaders } from '../../core/document-readers'
import { DocumentHead } from '../../head'
import { adminMessages } from '../../i18n'
import { PageTitle } from '../../page-title'
import inlineScripts from '../../reading-room/generated/inline-scripts.json'
import { guestPath, roomPath } from '../../reading-room/paths'
import { type RoomPanel, roomSessionMarker } from '../../reading-room/room-marker'
import { manageCsp } from '../origin'
import { artefactLabels } from './artefact-labels'
import { cataloguePath } from './catalogue-page'
import { CommentsPanel } from './comments-panel'
import { copyScript } from './copy'
import { documentPlace } from './document-place'
import { FlashNotice } from './flash-notice'
import { NavIcon, type NavIconName } from './nav-icons'
import { AudienceBadges, type UiContext } from './page'
import { navigationFlash } from './page-navigation'
import { presenterLabels } from './presenter-labels'

export type RoomDocument = {
  actor: Actor
  artefact: { id: string; slug: string; title: string }
  readers: DocumentReaders
}

// What the bar shows of a document, for a page that needs nothing else about it.
export async function roomDocument(
  { env: { DB: db } }: Runtime,
  actor: Actor,
  slug: string,
  expectedId?: string,
): Promise<RoomDocument> {
  const { id, title } = await liveHead(db, actor, slug, 'reader', expectedId)
  return { actor, artefact: { id, slug, title }, readers: await documentReaders(db, actor, id) }
}

// Narrow screens hide the label but keep it as the accessible name.
function ButtonContent({ icon, children }: { icon: NavIconName; children: Child }) {
  return (
    <>
      <NavIcon name={icon} class="forge-room__icon" />
      <span class="forge-room__label">{children}</span>
    </>
  )
}

const panelId = (name: RoomPanel) => `forge-room-panel-${name}`

// The document under its bar. Its panels share one place beside it: links open and close them, so they
// need no script. All wait in the page, so that changing panels keeps the slide and a comment being typed.
// A page without `details`, such as the review of an access change, leads to the room for them.
export async function roomPage(
  c: UiContext,
  session: BrowserSession,
  { actor, artefact, readers }: RoomDocument,
  { open, share, details }: { open: RoomPanel | null; share: Child; details?: Child },
) {
  const { config } = c.env
  const { slug } = artefact
  c.header(
    'Content-Security-Policy',
    manageCsp(true, undefined, {
      readOrigin: config.readOrigin,
      scripts: [inlineScripts.room.hash, inlineScripts.panel.hash],
    }),
  )
  const labels = artefactLabels(config)
  const presenter = presenterLabels(config)
  const flash = await navigationFlash(c, session, artefact.id, undefined, actor)
  const notice = flash && <FlashNotice notice={flash} config={config} />
  const internal = (isDelegated(actor) ? actor.delegated : actor).affiliation === 'internal'
  const path = roomPath(slug)
  // The page itself holds the read session, so its panel links skip the round trip that confirms it.
  const closed = `${path}?${roomSessionMarker}=1`
  const panels: { name: RoomPanel; icon: NavIconName; action: string; title: string; content?: Child }[] = [
    {
      name: 'comments',
      icon: 'comment',
      action: labels.roomComment,
      title: labels.roomPanel,
      content: (
        <CommentsPanel
          config={config}
          slug={slug}
          internal={internal}
          outside={internal ? readers.outside : null}
        />
      ),
    },
    { name: 'share', icon: 'short', action: labels.roomShare, title: labels.roomShare, content: share },
    {
      name: 'details',
      icon: 'details',
      action: labels.roomDetails,
      title: labels.roomDetails,
      content: details,
    },
  ]
  return c.html(
    html`<!doctype html>${(
      <html lang={config.locale} data-forge-scheme={config.scheme}>
        <DocumentHead config={config} title={`${artefact.title} · ${config.name}`} />
        <body>
          <div class="forge-room">
            <header class="forge-room__bar">
              <a class="forge-room__button" href="/" aria-label={labels.roomHome}>
                <img class="forge-room__home" src={brandMark(config, 'favicon')} alt="" />
              </a>
              <a class="forge-room__button" id="forge-room-back" href={cataloguePath}>
                <ButtonContent icon="back">{labels.roomBack}</ButtonContent>
              </a>
              <div class="forge-room__heading" title={artefact.title}>
                <PageTitle>{artefact.title}</PageTitle>
                <span class="forge-room__access">
                  <AudienceBadges
                    config={config}
                    scope={readers.scope}
                    shared={readers.shared}
                    t={adminMessages(config.locale)}
                  />
                </span>
              </div>
              <nav
                class="forge-room__navigation"
                id="forge-room-navigation"
                aria-label={labels.readingRoom}
                hidden
              >
                <button type="button" class="forge-room__button" id="forge-room-previous" disabled>
                  <ButtonContent icon="back">{presenter.previous}</ButtonContent>
                </button>
                <span
                  id="forge-room-position"
                  data-template={presenter.slide}
                  data-unknown={presenter.unknown}
                >
                  {presenter.unknown}
                </span>
                <button type="button" class="forge-room__button" id="forge-room-next" disabled>
                  <ButtonContent icon="next">{presenter.next}</ButtonContent>
                </button>
              </nav>
              <noscript>
                <a class="forge-room__button" href={`${config.readOrigin}/a/${slug}/`}>
                  {labels.roomDirect}
                </a>
              </noscript>
              <a class="forge-room__button" id="forge-room-present" href={`${path}?mode=presenter`} hidden>
                <ButtonContent icon="present">{presenter.present}</ButtonContent>
              </a>
              {panels.map(({ name, icon, action, content }) => (
                <a
                  class="forge-room__button"
                  id={`forge-room-${name}`}
                  href={name === open ? closed : documentPlace(slug, name).view}
                  aria-expanded={name === open ? 'true' : 'false'}
                  aria-controls={content && panelId(name)}
                >
                  <ButtonContent icon={icon}>{action}</ButtonContent>
                  {name === 'comments' && <span data-count="comments-total" />}
                </a>
              ))}
              <button type="button" class="forge-room__button" id="forge-room-fullscreen" hidden>
                <ButtonContent icon="fullscreen">{labels.roomFullscreen}</ButtonContent>
              </button>
            </header>
            {!open && notice}
            <div class="forge-room__body">
              <main class="forge-room__document">
                <div class="forge-room__loading">
                  <span
                    class="forge-room__status"
                    id="forge-room-status"
                    data-ready={labels.roomReady}
                    data-loading={labels.roomLoading}
                    data-unavailable={labels.roomUnavailable}
                    role="status"
                  />
                  <button type="button" class="forge-button" id="forge-room-retry" hidden>
                    {labels.roomRetry}
                  </button>
                </div>
                <iframe
                  class="forge-room__frame"
                  id="forge-room-guest"
                  src={`${config.readOrigin}${guestPath(slug)}`}
                  title={labels.readingRoom}
                />
              </main>
              {panels.map(
                ({ name, title, content }) =>
                  content && (
                    <aside
                      class="forge-room__panel"
                      id={panelId(name)}
                      aria-labelledby={`${panelId(name)}-title`}
                      hidden={name !== open}
                    >
                      <header class="forge-room__panel-head">
                        <h2 id={`${panelId(name)}-title`} tabindex={-1}>
                          {title}
                        </h2>
                        <a class="forge-room__button" id={`${panelId(name)}-close`} href={closed}>
                          {labels.roomClose}
                        </a>
                      </header>
                      {name === open && notice}
                      {content}
                    </aside>
                  ),
              )}
            </div>
          </div>
          <script>{raw(copyScript)}</script>
          <script>{raw(inlineScripts.room.code)}</script>
        </body>
      </html>
    )}`,
  )
}
