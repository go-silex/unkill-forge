import type { Hono } from 'hono'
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
import { accessChanged } from '../../core/reviewed-links'
import { type AdminTranslate, messages } from '../../i18n'
import { manageError } from '../access'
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
import { Notice, page, pageLink, type UiContext } from './page'

// Changing access in delegated mode, in up to three requests: see the groups, review, confirm. Only
// the last one writes (`saveDelegatedAccess`), and each is an operation of its own that decides again.
const accessPage = `${cataloguePath}/:slug/access`

// The audience a Manager has to look at before changing groups, from the refusal that wrote nothing.
type Current = { audience: OfferedAudience; sharing: DocumentSharing; actor: DelegatedProjection }
type Request = {
  c: UiContext
  session: BrowserSession
  t: AdminTranslate
  run: OperationRunner
  slug: string
}

type Settled<T> = { done: T } | { current: Current }

// The operation concerns the document the form names, whatever its slug names by now: groups are only ever
// described in that document's context.
async function changeOrCurrent<T>(
  { run }: Request,
  operation: string,
  artefactId: string,
  decide: (runtime: Runtime, actor: DelegatedProjection, groups: GroupDescriber | null) => Promise<T>,
): Promise<Settled<T>> {
  let current: Current | undefined
  try {
    const done = await run(
      operation,
      async ({ actor, groups }, runtime) => {
        if (!isDelegated(actor)) throw new Error('This form requires delegated mode')
        try {
          return await decide(runtime, actor, groups)
        } catch (error) {
          if (error instanceof StaleAudience) {
            const sharing = sharingIn(actor, error.context)
            current = { audience: error.current as OfferedAudience, sharing, actor }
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
function editor(
  { c, session, t, slug }: Request,
  artefactId: string,
  { actor, ...shown }: Current,
  changed: boolean,
) {
  const { config } = c.env
  const labels = delegatedAccessLabels(config)
  const path = `${cataloguePath}/${slug}`
  if (changed) c.status(409)
  return page(
    c,
    session,
    labels.editTitle(slug),
    <>
      {changed && (
        <Notice config={config} tone="warn">
          {labels.changed}
        </Notice>
      )}
      <AccessEditor {...{ config, t, path, slug, artefactId, ...shown }} />
    </>,
    { actor, lead: labels.editLead, beforeTitle: pageLink(path, labels.back(slug)) },
  )
}

// A refusal the person can act on is explained on the document's page, which shows its current access and links.
function refused({ c, session, slug }: Request, error: unknown) {
  const labels = delegatedAccessLabels(c.env.config)
  const notice =
    error instanceof ArtefactError &&
    (error.extra && 'reason' in error.extra && error.extra.reason === accessChanged
      ? labels.changed
      : error instanceof ShareLinkLimitError && labels.linkLimit)
  return settleAction(
    c,
    session,
    `${cataloguePath}/${slug}`,
    () => (notice ? Promise.resolve({ notice, recorded: false }) : Promise.reject(error)),
    true,
  )
}

export function registerDelegatedAccessPage(app: Hono<{ Bindings: Runtime }>) {
  // The steps answer a form; an address opened again starts from the document.
  app.get(accessPage, (c) => {
    const target = slug.safeParse(c.req.param('slug'))
    if (c.env.config.authority.mode !== 'delegated' || !target.success) return c.notFound()
    return c.redirect(`${cataloguePath}/${target.data}#access`, 303)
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
      const request = { c, session, t, run, slug: target.data }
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
      const path = `${cataloguePath}/${target.data}`
      let reviewed: Settled<{ actor: DelegatedProjection; preview: AudiencePreview }>
      try {
        reviewed = await changeOrCurrent(
          request,
          'manage.access_review',
          artefactId,
          async (runtime, actor, query) => ({
            actor,
            preview: await previewDelegatedAudience(
              runtime,
              actor,
              query,
              target.data,
              input.change,
              artefactId,
            ),
          }),
        )
      } catch (error) {
        return refused(request, error)
      }
      if ('current' in reviewed) return editor(request, artefactId, reviewed.current, true)
      const { actor, preview } = reviewed.done
      return page(
        c,
        session,
        labels.reviewTitle,
        <AccessReview {...{ config, t, path, preview, access: input }} />,
        {
          actor,
          lead: labels.reviewLead(target.data),
          beforeTitle: pageLink(path, labels.back(target.data)),
        },
      )
    }, true),
  )
}

// The confirmed change. It may take the person's own access away, which is a success to report as such.
export async function saveDelegatedAccess(request: Request, { artefactId, change }: DelegatedChange) {
  const { c, session, slug } = request
  const labels = delegatedAccessLabels(c.env.config)
  const path = `${cataloguePath}/${slug}`
  const save = async (
    runtime: Runtime,
    actor: DelegatedProjection,
    query: GroupDescriber | null,
  ): Promise<ActionResult> => {
    const { shareLink } = await setDelegatedAudience(runtime, actor, query, slug, change, artefactId)
    let lost = labels.savedWithoutAccess
    let target = cataloguePath
    try {
      const access = await currentAccess(runtime, actor, slug, artefactId)
      if (access === 'manager') {
        // The document's page alone can show the new link, to whoever still manages it.
        const link = shareLink && { id: shareLink.id, identity: actor.delegated.identity }
        const { accessSaved, shareCreated } = messages(c.env.config).admin
        return { notice: link ? `${accessSaved} ${shareCreated}` : accessSaved, path, link, actor }
      }
      if (access) {
        lost = labels.savedLessAccess
        target = path
      }
    } catch (error) {
      // The change is already recorded; a failed lookup must not invite a second submission.
      console.error(
        'Forge redirect access check unavailable',
        error instanceof Error ? error.name : 'unknown',
      )
      lost = labels.savedUnconfirmed
    }
    return { notice: shareLink ? `${lost} ${labels.savedLink}` : lost, path: target, actor }
  }
  let saved: Settled<ActionResult>
  try {
    saved = await changeOrCurrent(request, 'manage.artefact_action', artefactId, save)
  } catch (error) {
    return refused(request, error)
  }
  if ('current' in saved) return editor(request, artefactId, saved.current, true)
  const { done } = saved
  return settleAction(c, session, path, () => Promise.resolve(done), true)
}
