import type { Hono } from 'hono'
import type { Runtime } from '../../config'
import { type Actor, isContextual, isDelegated } from '../../core/actor-projection'
import { ArtefactError } from '../../core/artefact-error'
import { artefactGroupOptions } from '../../core/artefact-group-options'
import {
  artefactView,
  canReadArtefact,
  createShareLink,
  deleteArtefact,
  getShareLink,
  listEligibleOwners,
  listRevisions,
  renameArtefact,
  restoreRevision,
  revokeAllShareLinks,
  revokeShareLink,
  setArtefactTags,
  setAudience,
  transferArtefact,
} from '../../core/artefacts'
import { setDelegatedAudience } from '../../core/delegated-audience'
import { externalSharingCapability } from '../../core/external-sharing'
import type { Member } from '../../core/index'
import { pagePreviews } from '../../core/page-previews'
import { readForm } from '../../http'
import { messages } from '../../i18n'
import { manageError } from '../access'
import {
  type ActionResult,
  nextPage,
  operationBrowser,
  readAction,
  sessionOperation,
  settleAction,
} from './admin-browser'
import { artefactAction, delegatedAction, id, shareCopyFields, slug } from './artefact-actions'
import { ArtefactDetail } from './artefact-detail'
import { artefactLabels } from './artefact-labels'
import { ownerQuery } from './artefact-owners'
import { cataloguePath } from './catalogue-page'
import { accessFormLimit, grantField, reference } from './delegated-access-form'
import { page } from './page'

const detailPath = (slug: string) => `${cataloguePath}/${slug}`

// The local member for actions that delegated mode does not serve yet.
function localMember(actor: Actor): Member {
  if (isDelegated(actor)) throw new Error('Delegated mode does not serve this action')
  return actor
}

// Where the actor lands after changing who has access, on the facts of the operation that changed it.
async function afterAccessChange(runtime: Runtime, actor: Actor, slug: string, artefactId: string) {
  try {
    return (await canReadArtefact(runtime, actor, slug, artefactId)) ? detailPath(slug) : cataloguePath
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
        const actor = operation.actor
        const delegated = isDelegated(actor)
        const slugValue = slug.safeParse(c.req.param('slug'))
        if (!slugValue.success) return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
        const currentSlug = slugValue.data
        const path = detailPath(currentSlug)
        const fileCursor = c.req.query('files')
        const revisionCursor = c.req.query('revisions')
        const add = delegated ? c.req.query('add') : undefined
        const chosen = add === undefined ? undefined : reference.safeParse(add)
        if (chosen && !chosen.success) throw new ArtefactError('invalid_input', 'Invalid group choice')
        const { artefact, audience } = await artefactView(runtime, operation, currentSlug, {
          cursor: fileCursor,
          choice: chosen?.data,
        })
        const query = ownerQuery(c.req.query('ownerQuery'))
        const [history, previews, eligible, groupOptions, capable] = await Promise.all([
          listRevisions(runtime, actor, currentSlug, revisionCursor, artefact.id),
          pagePreviews(runtime, session, operation, [artefact]),
          !delegated && artefact.canTransfer
            ? listEligibleOwners(c.env, actor, currentSlug, artefact.id, query)
            : undefined,
          !delegated && artefact.grantSnapshot !== null ? artefactGroupOptions(c.env, actor) : [],
          artefact.access === 'manager' && !isContextual(actor)
            ? externalSharingCapability(runtime.env.DB, c.env.config, actor)
            : null,
        ])
        const { config } = c.env
        const { detail: labels } = messages(config)
        const params = new URLSearchParams()
        if (fileCursor) params.set('files', fileCursor)
        if (revisionCursor) params.set('revisions', revisionCursor)
        const pageParams = query && artefact.canTransfer ? new URLSearchParams(params) : params
        if (pageParams !== params) pageParams.set('ownerQuery', query)
        return page(
          c,
          session,
          artefact.title,
          <ArtefactDetail
            {...{ config, artefact, path, t, params, query }}
            preview={previews.get(artefact.slug)}
            delegated={delegated}
            contextual={isContextual(actor)}
            audience={audience}
            revisions={history.revisions}
            filesNext={nextPage(path, artefact.nextCursor, t('nextFiles'), pageParams, 'files')}
            revisionsNext={nextPage(path, history.nextCursor, t('nextRevisions'), pageParams, 'revisions')}
            eligibleOwners={eligible?.owners}
            groupOptions={groupOptions}
            capable={capable}
            customKeys={delegated ? actor.delegated.admin : actor.role === 'admin'}
          />,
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

  app.post(
    '/artefacts/:slug',
    sessionOperation(async (c, session, t, run) => {
      const slugValue = slug.safeParse(c.req.param('slug'))
      if (!slugValue.success) return manageError(c.env.config, 404, t('not_found'), { home: cataloguePath })
      const currentSlug = slugValue.data
      const copy = artefactLabels(c.env.config)
      const input = await (c.env.config.authority.mode === 'delegated'
        ? readAction(c, t, delegatedAction[c.env.config.contractVersion], grantField, accessFormLimit)
        : readAction(c, t, artefactAction))
      if (input instanceof Response) return input
      return settleAction(
        c,
        session,
        detailPath(currentSlug),
        () =>
          run(
            'manage.artefact_action',
            async ({ actor: operationActor, groups: query }, runtime): Promise<ActionResult> => {
              switch (input.action) {
                case 'tags':
                  await setArtefactTags(
                    runtime,
                    operationActor,
                    currentSlug,
                    input.tags.trim() ? input.tags.split(',').map((tag) => tag.trim()) : [],
                    input.artefactId,
                  )
                  return { message: 'tagsSaved', actor: operationActor }
                case 'rename':
                  await renameArtefact(runtime, operationActor, currentSlug, input.slug, input.artefactId)
                  return { message: 'artefactRenamed', path: detailPath(input.slug), actor: operationActor }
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
                case 'delegated-access': {
                  const { change, artefactId } = input
                  if (!isDelegated(operationActor))
                    throw new Error('Application groups require delegated mode')
                  const { shareLink } = await setDelegatedAudience(
                    runtime,
                    operationActor,
                    query,
                    currentSlug,
                    change,
                    artefactId,
                  )
                  const path = await afterAccessChange(runtime, operationActor, currentSlug, artefactId)
                  // The document's page alone can show the new link, to whoever still manages it.
                  const link =
                    shareLink && path !== cataloguePath
                      ? { id: shareLink.id, identity: operationActor.delegated.identity }
                      : undefined
                  return { message: 'accessSaved', path, link, actor: operationActor }
                }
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
                      : await afterAccessChange(c.env, actor, currentSlug, input.artefactId)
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
                    path: await afterAccessChange(c.env, actor, currentSlug, input.artefactId),
                  }
                case 'restore-revision':
                  await restoreRevision(
                    c.env,
                    actor,
                    currentSlug,
                    input.revision,
                    undefined,
                    input.artefactId,
                  )
                  return { message: 'revisionRestored' }
              }
            },
          ),
        true,
      )
    }, true),
  )
}
