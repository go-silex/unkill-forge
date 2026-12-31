import type { Hono } from 'hono'
import type { Runtime } from '../../config'
import { type Actor, isDelegated } from '../../core/actor-projection'
import {
  canReadArtefact,
  createShareLink,
  deleteArtefact,
  getShareLink,
  renameArtefact,
  restoreRevision,
  revokeAllShareLinks,
  revokeShareLink,
  setArtefactArchived,
  setArtefactTagGroup,
  setArtefactTitle,
  setAudience,
  transferArtefact,
} from '../../core/artefacts'
import type { Member } from '../../core/index'
import { pagePreviews } from '../../core/page-previews'
import { readForm } from '../../http'
import { messages } from '../../i18n'
import { roomPanel } from '../../reading-room/room-marker'
import { manageError } from '../access'
import {
  type ActionResult,
  operationBrowser,
  readAction,
  sessionOperation,
  settleAction,
} from './admin-browser'
import { artefactAction, delegatedAction, id, shareCopyFields, slug } from './artefact-actions'
import { ArtefactDetail } from './artefact-detail'
import { artefactLabels } from './artefact-labels'
import { cataloguePath } from './catalogue-page'
import { accessFormLimit, grantField } from './delegated-access-form'
import { saveDelegatedAccess } from './delegated-access-page'
import { lifecycleLabels } from './document-lifecycle-labels'
import { type DocumentPlace, documentPlace } from './document-place'
import { documentView } from './document-view'
import { page } from './page'

// The local member for actions that delegated mode does not serve yet.
function localMember(actor: Actor): Member {
  if (isDelegated(actor)) throw new Error('Delegated mode does not serve this action')
  return actor
}

// Where the actor lands after changing who has access, on the facts of the operation that changed it.
async function afterAccessChange(
  runtime: Runtime,
  actor: Actor,
  slug: string,
  artefactId: string,
  place: DocumentPlace,
) {
  try {
    return (await canReadArtefact(runtime, actor, slug, artefactId)) ? place.view : cataloguePath
  } catch (error) {
    // The change is already recorded; a failed redirect lookup must not invite a second submission.
    console.error('Forge redirect access check unavailable', error instanceof Error ? error.name : 'unknown')
    return cataloguePath
  }
}

export function registerArtefactPages(app: Hono<{ Bindings: Runtime }>) {
  app.get(
    '/artefacts/:slug',
    operationBrowser(
      'manage.artefact',
      'member',
      async (c, session, operation, t, runtime) => {
        const { actor } = operation
        const slugValue = slug.safeParse(c.req.param('slug'))
        if (!slugValue.success) return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
        const currentSlug = slugValue.data
        const view = await documentView(
          c,
          operation,
          t,
          runtime,
          currentSlug,
          documentPlace(currentSlug, null),
        )
        const { artefact, config } = view
        const previews = await pagePreviews(runtime, session, operation, [artefact])
        const { detail: labels } = messages(config)
        return page(
          c,
          session,
          artefact.title,
          <ArtefactDetail {...view} preview={previews.get(artefact.slug)} />,
          {
            flashArtefactId: artefact.id,
            actor,
            beforeTitle: (
              <nav class="forge-breadcrumb" aria-label={labels.breadcrumb}>
                <a href={cataloguePath}>{t('artefacts')}</a>
                <span aria-hidden="true"> › </span>
                <span aria-current="page">{currentSlug}</span>
              </nav>
            ),
          },
        )
      },
      true,
    ),
  )

  app.post(
    '/artefacts/:slug/share-links/:id/copy',
    sessionOperation(async (c, _session, t, run) => {
      const currentSlug = slug.safeParse(c.req.param('slug'))
      const shareId = id.safeParse(c.req.param('id'))
      if (!currentSlug.success || !shareId.success)
        return manageError(c.env.config, 404, t('not_found'), { home: cataloguePath })
      const form = await readForm(c.req.raw)
      const parsed = form && shareCopyFields.safeParse(Object.fromEntries(form))
      if (!parsed?.success) return manageError(c.env.config, 400, t('malformed'), { home: cataloguePath })
      return c.json(
        await run('manage.copy_share_link', ({ actor }, runtime) =>
          getShareLink(runtime, actor, shareId.data, currentSlug.data, parsed.data.artefactId),
        ),
      )
    }, true),
  )

  // The share address itself, in a tab of its own: its key alone decides what that page shows.
  app.get(
    '/artefacts/:slug/share-links/:id/open',
    sessionOperation(async (c, _session, t, run) => {
      const currentSlug = slug.safeParse(c.req.param('slug'))
      const shareId = id.safeParse(c.req.param('id'))
      if (!currentSlug.success || !shareId.success)
        return manageError(c.env.config, 404, t('not_found'), { home: cataloguePath })
      const { url } = await run('manage.open_share_link', ({ actor }, runtime) =>
        getShareLink(runtime, actor, shareId.data, currentSlug.data),
      )
      return c.redirect(url, 302)
    }, true),
  )

  app.post(
    '/artefacts/:slug',
    sessionOperation(async (c, session, t, run) => {
      const slugValue = slug.safeParse(c.req.param('slug'))
      if (!slugValue.success) return manageError(c.env.config, 404, t('not_found'), { home: cataloguePath })
      const currentSlug = slugValue.data
      const place = documentPlace(currentSlug, roomPanel(c.req.query('panel')))
      const copy = artefactLabels(c.env.config)
      const lifecycle = lifecycleLabels(c.env.config)
      const input = await (c.env.config.authority.mode === 'delegated'
        ? readAction(c, t, delegatedAction, grantField, accessFormLimit)
        : readAction(c, t, artefactAction))
      if (input instanceof Response) return input
      if (input.action === 'delegated-access')
        return saveDelegatedAccess({ c, session, t, run, slug: currentSlug, place }, input)
      return settleAction(
        c,
        session,
        place.view,
        () =>
          run('manage.artefact_action', async ({ actor: operationActor }, runtime): Promise<ActionResult> => {
            switch (input.action) {
              case 'tags':
                await setArtefactTagGroup(
                  runtime,
                  operationActor,
                  currentSlug,
                  null,
                  input.tags.trim() ? input.tags.split(',').map((tag) => tag.trim()) : [],
                  input.artefactId,
                )
                return { message: 'tagsSaved', actor: operationActor }
              case 'title': {
                const { artefactId, title, updatedAt } = input
                const read = { id: artefactId, updatedAt }
                await setArtefactTitle(runtime, operationActor, currentSlug, title, read, artefactId)
                return { notice: lifecycle.titleSaved, actor: operationActor }
              }
              case 'family': {
                const { family, artefactId } = input
                const value = input.added || input.value
                const tags = value ? [family + value] : []
                await setArtefactTagGroup(runtime, operationActor, currentSlug, family, tags, artefactId)
                const { catalogueFacets, locale } = c.env.config
                const label = catalogueFacets.find(({ prefix }) => prefix === family)?.label[locale] ?? ''
                return { notice: lifecycle.valueSaved(label), actor: operationActor }
              }
              case 'archive':
              case 'unarchive': {
                const archived = input.action === 'archive'
                await setArtefactArchived(runtime, operationActor, currentSlug, archived, input.artefactId)
                return { notice: lifecycle[archived ? 'archived' : 'unarchived'], actor: operationActor }
              }
              case 'rename':
                await renameArtefact(runtime, operationActor, currentSlug, input.slug, input.artefactId)
                return {
                  message: 'artefactRenamed',
                  path: documentPlace(input.slug, place.panel).view,
                  actor: operationActor,
                }
              case 'delete':
                await deleteArtefact(runtime, operationActor, currentSlug, input.artefactId)
                return { message: 'artefactDeleted', path: cataloguePath, actor: operationActor }
              case 'create-share': {
                const { artefactId } = input
                const { id, url } = await createShareLink(
                  runtime,
                  operationActor,
                  { slug: currentSlug, label: input.label || undefined, key: input.key || undefined },
                  artefactId,
                )
                return isDelegated(operationActor)
                  ? {
                      message: 'shareCreated',
                      link: { id, identity: operationActor.delegated.identity },
                      actor: operationActor,
                    }
                  : { message: 'shareCreated', secret: url, artefactId }
              }
              case 'revoke-share':
                await revokeShareLink(runtime, operationActor, input.id, currentSlug, input.artefactId)
                return { message: 'shareRevoked', actor: operationActor }
              case 'revoke-all':
                await revokeAllShareLinks(
                  runtime,
                  operationActor,
                  currentSlug,
                  input.artefactId,
                  input.confirmedCount,
                )
                return { notice: copy.revokedAll, actor: operationActor }
            }
            const actor = localMember(operationActor)
            switch (input.action) {
              case 'access': {
                const groups = input.removeGroup
                  ? input.groups?.filter(({ group }) => group !== input.removeGroup)
                  : input.groups
                await setAudience(
                  c.env,
                  actor,
                  currentSlug,
                  {
                    visibility: input.visibility,
                    internalAccess: input.internalAccess,
                    groups:
                      input.groupChoice && groups && input.groupAccess
                        ? [...groups, { ...input.groupChoice, access: input.groupAccess }]
                        : groups,
                    grantSnapshot: input.grantSnapshot,
                  },
                  input.artefactId,
                )
                const path =
                  actor.role === 'admin'
                    ? undefined
                    : await afterAccessChange(c.env, actor, currentSlug, input.artefactId, place)
                return { message: 'accessSaved', path }
              }
              case 'transfer':
                await transferArtefact(
                  c.env,
                  actor,
                  currentSlug,
                  input.newOwnerId,
                  input.expectedOwnerId,
                  input.artefactId,
                )
                return {
                  notice: copy.ownershipTransferred,
                  path: await afterAccessChange(c.env, actor, currentSlug, input.artefactId, place),
                }
              case 'restore-revision':
                await restoreRevision(c.env, actor, currentSlug, input.revision, undefined, input.artefactId)
                return { message: 'revisionRestored' }
            }
          }),
        true,
      )
    }, true),
  )
}
