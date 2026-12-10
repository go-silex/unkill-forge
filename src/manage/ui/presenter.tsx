import { html, raw } from 'hono/html'
import type { Member } from '../../core'
import { DocumentHead } from '../../head'
import { audienceScript } from '../../reading-room/audience-script'
import { guestPath, roomPath, roomSessionMarker } from '../../reading-room/paths'
import { presenterScript } from '../../reading-room/presenter-script'
import { roomScript } from '../../reading-room/room-script'
import { artefactLabels } from './artefact-labels'
import type { UiContext } from './page'
import { presenterLabels } from './presenter-labels'

// The audience URL keeps the room-session marker: the console already holds the read session, and
// skipping the handoff keeps the channel ID in the fragment.
const audiencePath = (slug: string) => `${roomPath(slug)}?mode=audience&${roomSessionMarker}=1`
const notesPath = (slug: string) => `${roomPath(slug)}/notes`

export function presenterConsole(c: UiContext, slug: string, member: Member) {
  const { config } = c.env
  const labels = presenterLabels(config)
  const room = artefactLabels(config)
  const guest = `${config.readOrigin}${guestPath(slug)}`
  const notes = member.affiliation === 'internal'
  return c.html(
    html`<!doctype html>${(
      <html lang={config.locale} data-forge-scheme={config.scheme}>
        <DocumentHead config={config} title={`${labels.console} · ${slug} · ${config.name}`} />
        <body>
          <main
            class="forge-presenter"
            id="forge-presenter"
            data-audience={audiencePath(slug)}
            data-window={`forge-audience-${slug}`}
            data-notes={notes ? notesPath(slug) : undefined}
            data-slide={labels.slide}
            data-section={labels.section}
            data-unknown={labels.unknown}
            data-linked={labels.linked}
            data-lost={labels.lost}
            data-mismatch={labels.mismatch}
            data-revision-mismatch={labels.revisionMismatch}
            data-unavailable={labels.unavailable}
            data-no-slide-notes={labels.noSlideNotes}
            data-loading={labels.loadingNotes}
            data-no-global-notes={labels.noGlobalNotes}
          >
            <header class="forge-presenter__bar">
              <h1 class="forge-presenter__title">
                {labels.console} · <a href={roomPath(slug)}>{slug}</a>
              </h1>
              <dl class="forge-presenter__times">
                <div>
                  <dt>{labels.clock}</dt>
                  <dd id="forge-presenter-clock" />
                </div>
                <div>
                  <dt>{labels.timer}</dt>
                  <dd id="forge-presenter-timer">0:00</dd>
                </div>
              </dl>
              <button type="button" class="forge-button" id="forge-presenter-reset">
                {labels.reset}
              </button>
              <span
                class="forge-presenter__link"
                id="forge-presenter-link"
                role="status"
                data-state="waiting"
              >
                {labels.waiting}
              </span>
              <button type="button" class="forge-button forge-button--primary" id="forge-presenter-open">
                {labels.openAudience}
              </button>
              <a href={roomPath(slug)}>{labels.backToRoom}</a>
            </header>
            <p class="forge-presenter__help">{labels.audienceHint}</p>
            <section class="forge-presenter__stage" aria-label={labels.current}>
              <p class="forge-presenter__position" id="forge-presenter-position" role="status">
                {labels.unknown}
              </p>
              <span class="forge-sr-only" id="forge-room-status" data-ready={room.roomReady} role="status">
                {room.roomLoading}
              </span>
              <div class="forge-presenter__screen">
                <iframe
                  class="forge-presenter__frame"
                  id="forge-room-guest"
                  src={`${guest}?presenting=1`}
                  title={labels.current}
                  tabindex={-1}
                />
              </div>
              <p class="forge-presenter__help" id="forge-presenter-hint" hidden>
                {labels.followed}
              </p>
              <div class="forge-presenter__nav">
                <button type="button" class="forge-button" id="forge-presenter-previous">
                  {labels.previous}
                </button>
                <button
                  type="button"
                  class="forge-button forge-button--primary"
                  id="forge-presenter-next-slide"
                >
                  {labels.next}
                </button>
              </div>
            </section>
            <aside class="forge-presenter__side">
              <section id="forge-presenter-next-box" aria-label={labels.upcoming} hidden>
                <h2>{labels.upcoming}</h2>
                <div class="forge-presenter__screen">
                  <iframe
                    class="forge-presenter__frame"
                    id="forge-presenter-next"
                    src={`${guest}?presenting=preview`}
                    title={labels.upcoming}
                    tabindex={-1}
                  />
                </div>
                <p id="forge-presenter-preview-unavailable" role="status" hidden>
                  {labels.previewUnavailable}
                </p>
              </section>
              <p class="forge-notice" id="forge-presenter-warning" role="status" hidden />
              {notes && (
                <>
                  <section>
                    <h2>{labels.slideNotes}</h2>
                    <div class="forge-presenter__notes" id="forge-presenter-slide-notes">
                      {labels.loadingNotes}
                    </div>
                  </section>
                  <section>
                    <h2>{labels.globalNotes}</h2>
                    <div class="forge-presenter__notes" id="forge-presenter-global-notes" />
                  </section>
                </>
              )}
            </aside>
          </main>
          <script>{raw(roomScript)}</script>
          <script>{raw(presenterScript)}</script>
        </body>
      </html>
    )}`,
  )
}

export function audienceWindow(c: UiContext, slug: string) {
  const { config } = c.env
  const labels = presenterLabels(config)
  return c.html(
    html`<!doctype html>${(
      <html lang={config.locale} data-forge-scheme={config.scheme}>
        <DocumentHead config={config} title={`${labels.audience} · ${slug} · ${config.name}`} />
        <body class="forge-audience">
          <iframe
            class="forge-audience__frame"
            id="forge-room-guest"
            src={`${config.readOrigin}${guestPath(slug)}?presenting=1`}
            title={slug}
          />
          <p class="forge-audience__link" id="forge-audience-link" role="status" hidden>
            {labels.audienceLost}
          </p>
          <script>{raw(audienceScript)}</script>
        </body>
      </html>
    )}`,
  )
}
