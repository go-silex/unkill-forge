import type { Hono } from 'hono'
import type { Child } from 'hono/jsx'
import type { Runtime } from '../../config'
import type { BrowserSession } from '../../core'
import { type DelegatedProjection, isDelegated } from '../../core/actor-projection'
import { ArtefactError } from '../../core/artefact-error'
import { currentAccess } from '../../core/artefact-queries'
import { type GroupDescriber, setDelegatedAudience } from '../../core/delegated-audience'
import { StaleAudience } from '../../core/delegated-audience-plan'
import { type AudiencePreview, previewDelegatedAudience } from '../../core/delegated-audience-preview'
import type { OfferedAudience } from '../../core/delegated-audience-view'
import { type DocumentSharing, sharingIn } from '../../core/document-sharing'
import { ShareLinkLimitError } from '../../core/new-share-link'
import type { OperationContext } from '../../core/operation'
import { accessChanged } from '../../core/reviewed-links'
import { type AdminTranslate, messages } from '../../i18n'
import { manageError } from '../access'
import { accessNow } from './access-notice'
import {
  type ActionResult,
  type OperationRunner,
  readAction,
  sessionOperation,
  settleAction,
} from './admin-browser'
import { slug } from './artefact-actions'
import { cataloguePath } from './catalogue-page'
import { AccessEditor, AccessReview } from './delegated-access'
import { accessFormLimit, type DelegatedChange, delegatedStep, grantField } from './delegated-access-form'
import { delegatedAccessLabels } from './delegated-access-labels'
import { type DocumentPlace, documentPlace, roomPanelPath } from './document-place'
import { type DocumentFacts, documentView } from './document-view'
import { Notice, type UiContext } from './page'
import { roomPage } from './room-page'

// Changing access in delegated mode, in up to three requests: see the groups, review, confirm. Only
// the last one writes (`saveDelegatedAccess`), and each is an operation of its own that decides again.
const accessPage = `${cataloguePath}/:slug/access`

// The audience a Manager has to look at before changing groups, from the refusal that wrote nothing.
type Current = {
  audience: OfferedAudience
  sharing: DocumentSharing
  actor: DelegatedProjection
  room: DocumentFacts
}
type Request = {
  c: UiContext
  session: BrowserSession
  t: AdminTranslate
  run: OperationRunner
  slug: string
  place: DocumentPlace
}

type Settled<T> = { done: T } | { current: Current }

// The room around a step taken in the Share panel, on the facts of the step's own operation and only for the
// document the step decided on, whatever its slug names by now.
async function roomOf(request: Request, operation: OperationContext, runtime: Runtime, id: string) {
  const { c, t, slug } = request
  // The step may have spent the operation's one query on groups.
  const view = await documentView(c, { ...operation, subjects: undefined }, t, runtime, slug)
  // Read last, after everything the step shows: only who still manages the document sees it.
  if (view.artefact.id !== id || (await currentAccess(runtime, operation.actor, slug, id)) !== 'manager')
    throw new ArtefactError('not_found', 'Artefact not found')
  return view
}

// A step in the Share panel.
function step(
  { c, session }: Request,
  { room, actor }: Pick<Current, 'room' | 'actor'>,
  { title, lead }: { title: string; lead: string },
  content: Child,
) {
  return roomPage(c, session, actor, room, {
    open: 'share',
    share: (
      <div class="forge-detail">
        <h3>{title}</h3>
        <p>{lead}</p>
        {content}
      </div>
    ),
  })
}

// The operation concerns the document the form names, whatever its slug names by now: groups are only ever
// described in that document's context.
async function changeOrCurrent<T>(
  request: Request,
  operation: string,
  artefactId: string,
  decide: (
    runtime: Runtime,
    actor: DelegatedProjection,
    groups: GroupDescriber | null,
    room: () => Promise<Current['room']>,
  ) => Promise<T>,
): Promise<Settled<T>> {
  let current: Current | undefined
  try {
    const done = await request.run(
      operation,
      async (context, runtime) => {
        const { actor, groups } = context
        const room = () => roomOf(request, context, runtime, artefactId)
        if (!isDelegated(actor)) throw new Error('This form requires delegated mode')
        try {
          return await decide(runtime, actor, groups, room)
        } catch (error) {
          if (error instanceof StaleAudience) {
            const sharing = sharingIn(actor, error.context)
            current = { audience: error.current as OfferedAudience, sharing, actor, room: await room() }
          }
          throw error
        }
      },
      'member',
      { id: artefactId },
    )
    return { done }
  } catch (error) {
    if (current && error instanceof StaleAudience) return { current }
    throw error
  }
}

// `changed`: a change was refused because the audience is no longer the one it was decided on.
function editor(request: Request, artefactId: string, current: Current, changed: boolean) {
  const { c, t, slug, place } = request
  const { config } = c.env
  const { audience, sharing } = current
  const labels = delegatedAccessLabels(config)
  if (changed) c.status(409)
  return step(
    request,
    current,
    { title: labels.editTitle(slug), lead: labels.editLead },
    <>
      {changed && (
        <Notice config={config} tone="warn">
          {labels.changed}
        </Notice>
      )}
      <AccessEditor {...{ config, t, place, slug, artefactId, audience, sharing }} />
    </>,
  )
}

// A refusal the person can act on is explained in the Share panel, which shows its current access and links.
function refused({ c, session, place }: Request, error: unknown) {
  const labels = delegatedAccessLabels(c.env.config)
  const notice =
    error instanceof ArtefactError &&
    (error.extra && 'reason' in error.extra && error.extra.reason === accessChanged
      ? labels.changed
      : error instanceof ShareLinkLimitError && labels.linkLimit)
  return settleAction(
    c,
    session,
    place.view,
    () => (notice ? Promise.resolve({ notice, recorded: false }) : Promise.reject(error)),
    true,
  )
}

export function registerDelegatedAccessPage(app: Hono<{ Bindings: Runtime }>) {
  // The steps answer a form; an address opened again starts from the document.
  app.get(accessPage, (c) => {
    const target = slug.safeParse(c.req.param('slug'))
    if (c.env.config.authority.mode !== 'delegated' || !target.success) return c.notFound()
    return c.redirect(roomPanelPath(target.data, 'share'), 303)
  })

  app.post(
    accessPage,
    sessionOperation(async (c, session, t, run) => {
      const { config } = c.env
      const target = slug.safeParse(c.req.param('slug'))
      if (config.authority.mode !== 'delegated' || !target.success)
        return manageError(config, 404, t('not_found'), { home: cataloguePath })
      const input = await readAction(c, t, delegatedStep, grantField, accessFormLimit)
      if (input instanceof Response) return input
      const place = documentPlace(target.data, 'share')
      const request = { c, session, t, run, slug: target.data, place }
      const { artefactId } = input
      if (input.action === 'review-groups') {
        // Without a presentation, this change is always refused with the current audience.
        const groups = input.add === undefined ? [] : [{ reference: input.add, access: 'reader' as const }]
        const seen = await changeOrCurrent(
          request,
          'manage.access_groups',
          artefactId,
          (runtime, actor, query) =>
            previewDelegatedAudience(runtime, actor, query, target.data, { groups }, artefactId),
        )
        if ('done' in seen) throw new Error('A change of groups requires a presentation')
        return editor(request, artefactId, seen.current, false)
      }
      const labels = delegatedAccessLabels(config)
      let reviewed: Settled<Pick<Current, 'actor' | 'room'> & { preview: AudiencePreview }>
      try {
        reviewed = await changeOrCurrent(
          request,
          'manage.access_review',
          artefactId,
          async (runtime, actor, query, room) => {
            const preview = await previewDelegatedAudience(
              runtime,
              actor,
              query,
              target.data,
              input.change,
              artefactId,
            )
            return { actor, preview, room: await room() }
          },
        )
      } catch (error) {
        return refused(request, error)
      }
      if ('current' in reviewed) return editor(request, artefactId, reviewed.current, true)
      return step(
        request,
        reviewed.done,
        { title: labels.reviewTitle, lead: labels.reviewLead(target.data) },
        <AccessReview {...{ config, t, place, preview: reviewed.done.preview, access: input }} />,
      )
    }, true),
  )
}

// The confirmed change. It may take the person's own access away, which is a success to report as such.
export async function saveDelegatedAccess(request: Request, { artefactId, change }: DelegatedChange) {
  const { c, session, slug, place } = request
  const labels = delegatedAccessLabels(c.env.config)
  const save = async (
    runtime: Runtime,
    actor: DelegatedProjection,
    query: GroupDescriber | null,
  ): Promise<ActionResult> => {
    const { changed, shareLink, remaining } = await setDelegatedAudience(
      runtime,
      actor,
      query,
      slug,
      change,
      artefactId,
    )
    // Someone who can no longer read it only learns what turning off inherited access leaves open.
    const now =
      (await accessNow(runtime, actor, artefactId)) || (remaining?.length ? labels.remaining(remaining) : '')
    let lost = labels.savedWithoutAccess
    let target = cataloguePath
    try {
      const access = await currentAccess(runtime, actor, slug, artefactId)
      if (access === 'manager') {
        // The Share panel alone can show the new link, to whoever still manages it.
        const link = shareLink && { id: shareLink.id, identity: actor.delegated.identity }
        const { accessSaved, accessUnchanged, shareCreated } = messages(c.env.config).admin
        return {
          notice: `${changed ? accessSaved : accessUnchanged}${link ? ` ${shareCreated}` : ''}`,
          access: now,
          path: place.view,
          link,
          actor,
        }
      }
      if (access) {
        lost = labels.savedLessAccess
        target = place.view
      }
    } catch (error) {
      // The change is already recorded; a failed lookup must not invite a second submission.
      console.error(
        'Forge redirect access check unavailable',
        error instanceof Error ? error.name : 'unknown',
      )
      lost = labels.savedUnconfirmed
    }
    return {
      notice: `${lost}${shareLink ? ` ${labels.savedLink}` : ''}`,
      access: now,
      path: target,
      actor,
    }
  }
  let saved: Settled<ActionResult>
  try {
    saved = await changeOrCurrent(request, 'manage.artefact_action', artefactId, save)
  } catch (error) {
    return refused(request, error)
  }
  if ('current' in saved) return editor(request, artefactId, saved.current, true)
  const { done } = saved
  return settleAction(c, session, place.view, () => Promise.resolve(done), true)
}
