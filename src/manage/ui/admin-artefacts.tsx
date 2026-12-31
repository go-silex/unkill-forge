import type { Hono } from 'hono'
import type { Runtime } from '../../config'
import { type Actor, isDelegated } from '../../core/actor-projection'
import {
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
import { readForm } from '../../http'
import { roomPanel } from '../../reading-room/room-marker'
import { manageError } from '../access'
import { accessNow } from './access-notice'
import { type ActionResult, readAction, sessionOperation, settleAction } from './admin-browser'
import { artefactAction, delegatedAction, id, shareCopyFields, slug } from './artefact-actions'
import { artefactLabels } from './artefact-labels'
import { cataloguePath } from './catalogue-page'
import { accessFormLimit, grantField } from './delegated-access-form'
import { saveDelegatedAccess } from './delegated-access-page'
import { lifecycleLabels } from './document-lifecycle-labels'
import { documentPlace, roomPanelPath } from './document-place'

// The local member for actions that delegated mode does not serve yet.
function localMember(actor: Actor): Member {
  if (isDelegated(actor)) throw new Error('Delegated mode does not serve this action')
  return actor
}

export function registerArtefactPages(app: Hono<{ Bindings: Runtime }>) {
  // The former page of a document; the panel it opens decides who may see it.
  app.get('/artefacts/:slug', (c) => {
    const target = slug.safeParse(c.req.param('slug'))
    return target.success ? c.redirect(roomPanelPath(target.data, 'details'), 303) : c.notFound()
  })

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
      const panel = roomPanel(c.req.query('panel')) ?? 'details'
      const place = documentPlace(currentSlug, panel)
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
            const access = () => accessNow(runtime, operationActor, input.artefactId)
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
                return { notice: lifecycle.saved, actor: operationActor }
              }
              case 'family': {
                const { family, artefactId } = input
                const value = input.added || input.value
                const tags = value ? [family + value] : []
                await setArtefactTagGroup(runtime, operationActor, currentSlug, family, tags, artefactId)
                return { notice: lifecycle.saved, actor: operationActor }
              }
              case 'archive':
              case 'unarchive': {
                const archived = input.action === 'archive'
                await setArtefactArchived(runtime, operationActor, currentSlug, archived, input.artefactId)
                return { notice: lifecycle.saved, actor: operationActor }
              }
              case 'rename':
                await renameArtefact(runtime, operationActor, currentSlug, input.slug, input.artefactId)
                return {
                  message: 'artefactRenamed',
                  path: documentPlace(input.slug, panel).view,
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
                      access: await access(),
                      link: { id, identity: operationActor.delegated.identity },
                      actor: operationActor,
                    }
                  : { message: 'shareCreated', access: await access(), secret: url, artefactId }
              }
              case 'revoke-share':
                await revokeShareLink(runtime, operationActor, input.id, currentSlug, input.artefactId)
                return { message: 'shareRevoked', access: await access(), actor: operationActor }
              case 'revoke-all':
                await revokeAllShareLinks(
                  runtime,
                  operationActor,
                  currentSlug,
                  input.artefactId,
                  input.confirmedCount,
                )
                return { notice: copy.revokedAll, access: await access(), actor: operationActor }
            }
            const actor = localMember(operationActor)
            switch (input.action) {
              case 'access': {
                const groups = input.removeGroup
                  ? input.groups?.filter(({ group }) => group !== input.removeGroup)
                  : input.groups
                const { changed } = await setAudience(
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
                const level = await access()
                return {
                  message: changed ? 'accessSaved' : 'accessUnchanged',
                  access: level,
                  path: level ? undefined : cataloguePath,
                }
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
                  path: (await access()) ? undefined : cataloguePath,
                }
              case 'restore-revision':
                await restoreRevision(c.env, actor, currentSlug, input.revision, undefined, input.artefactId)
                return { message: 'revisionRestored', access: await access() }
            }
          }),
        true,
      )
    }, true),
  )
}
