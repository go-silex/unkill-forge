import type { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { artefactAccessValues, internalAccessValues } from '../../core/artefact-access'
import { maxGroupGrants } from '../../core/artefact-grants'
import { artefactGroupOptions } from '../../core/artefact-group-options'
import {
  canReadArtefact,
  createShareLink,
  deleteArtefact,
  getArtefactDetails,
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
import { galleryPreviewSlugs } from '../../core/gallery-previews'
import { groupSlug } from '../../core/groups'
import type { Member } from '../../core/index'
import { artefactPath } from '../../core/read-path'
import { readForm } from '../../http'
import { messages } from '../../i18n'
import { manageError } from '../access'
import { artefactBrowser, nextPage, operationBrowser, runAction } from './admin-browser'
import { ArtefactDetail } from './artefact-detail'
import { artefactLabels } from './artefact-labels'
import { ownerQuery } from './artefact-owners'
import { maxShareLabelLength } from './artefact-settings'
import { cataloguePath } from './catalogue-page'
import { page } from './page'

const detailPath = (slug: string) => `${cataloguePath}/${slug}`
const id = z.uuid()
const shareCopyFields = z.strictObject({ artefactId: id })
const slug = z
  .string()
  .max(64)
  .refine((value) => artefactPath(`/a/${value}`)?.slug === value)
const visibility = z.enum(['private', 'public'])
const groupChoice = z
  .string()
  .transform((value) => value.split(' '))
  .pipe(z.tuple([z.string().regex(groupSlug), id]))
  .transform(([group, expectedGroupId]) => ({ group, expectedGroupId }))
const groupGrants = z
  .string()
  .transform((value) =>
    value.split(/\r\n?|\n/).flatMap((line) => {
      const grant = line.trim()
      return grant ? [grant.split(/\s+/)] : []
    }),
  )
  .pipe(z.array(z.tuple([z.string().regex(groupSlug), z.enum(artefactAccessValues)])).max(maxGroupGrants))
  .transform((grants) => grants.map(([group, access]) => ({ group, access, existingOnly: true as const })))
const revision = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(Number)
  .pipe(z.int().positive())
const confirmedCount = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .transform(Number)
  .pipe(z.int().nonnegative())
const transferFields = { artefactId: id, expectedOwnerId: id, newOwnerId: id }
const artefactAction = z.discriminatedUnion('action', [
  z
    .strictObject({
      action: z.literal('access'),
      visibility,
      internalAccess: z.enum(internalAccessValues),
      groups: groupGrants.optional(),
      groupChoice: z.union([z.literal(''), groupChoice]).optional(),
      removeGroup: z.union([z.literal(''), z.string().regex(groupSlug)]).optional(),
      groupAccess: z.enum(artefactAccessValues).optional(),
      grantSnapshot: z.string().min(1).optional(),
      artefactId: id,
    })
    .refine(
      ({ groups, grantSnapshot, groupChoice, groupAccess, removeGroup }) =>
        (groups === undefined || grantSnapshot !== undefined) &&
        (!removeGroup || (groups !== undefined && grantSnapshot !== undefined)) &&
        (!groupChoice || (groups !== undefined && grantSnapshot !== undefined && groupAccess !== undefined)),
    ),
  z.strictObject({ action: z.literal('revoke-all'), artefactId: id, confirmedCount }),
  z.strictObject({ action: z.literal('transfer'), ...transferFields }),
  z.strictObject({ action: z.literal('restore-revision'), revision, artefactId: id }),
  z.strictObject({ action: z.literal('tags'), tags: z.string(), artefactId: id }),
  z.strictObject({
    action: z.literal('create-share'),
    artefactId: id,
    label: z.string().trim().max(maxShareLabelLength).optional(),
    key: z.string().optional(),
  }),
  z.strictObject({ action: z.literal('revoke-share'), id, artefactId: id }),
  z.strictObject({ action: z.literal('rename'), slug, artefactId: id }),
  z.strictObject({ action: z.literal('delete'), artefactId: id }),
])

async function afterAccessChange(runtime: Runtime, actor: Member, slug: string, artefactId: string) {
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
      async (c, session, operation, t) => {
        const actor = operation.actor
        const delegated = isDelegated(actor)
        const slugValue = slug.safeParse(c.req.param('slug'))
        if (!slugValue.success) return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
        const currentSlug = slugValue.data
        const path = detailPath(currentSlug)
        const fileCursor = c.req.query('files')
        const revisionCursor = c.req.query('revisions')
        const artefact = await getArtefactDetails(c.env, actor, currentSlug, fileCursor)
        const query = ownerQuery(c.req.query('ownerQuery'))
        const [history, previews, eligible, groupOptions] = await Promise.all([
          listRevisions(c.env, actor, currentSlug, revisionCursor, artefact.id),
          delegated ? new Set<string>() : galleryPreviewSlugs(c.env, [currentSlug], actor),
          !delegated && artefact.canTransfer
            ? listEligibleOwners(c.env, actor, currentSlug, artefact.id, query)
            : undefined,
          !delegated && artefact.grantSnapshot !== null ? artefactGroupOptions(c.env, actor) : [],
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
            preview={delegated ? false : previews.has(currentSlug)}
            readonly={delegated}
            revisions={history.revisions}
            filesNext={nextPage(path, artefact.nextCursor, t('nextFiles'), pageParams, 'files')}
            revisionsNext={nextPage(path, history.nextCursor, t('nextRevisions'), pageParams, 'revisions')}
            eligibleOwners={eligible?.owners}
            groupOptions={groupOptions}
            customKeys={delegated ? false : actor.role === 'admin'}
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
    artefactBrowser(async (c, _session, actor, t) => {
      const currentSlug = slug.safeParse(c.req.param('slug'))
      const shareId = id.safeParse(c.req.param('id'))
      if (!currentSlug.success || !shareId.success)
        return manageError(c.env.config, 404, t('not_found'), { home: cataloguePath })
      const form = await readForm(c.req.raw)
      const parsed = form && shareCopyFields.safeParse(Object.fromEntries(form))
      if (!parsed?.success) return manageError(c.env.config, 400, t('malformed'), { home: cataloguePath })
      return c.json(await getShareLink(c.env, actor, shareId.data, currentSlug.data, parsed.data.artefactId))
    }),
  )

  app.post(
    '/artefacts/:slug',
    artefactBrowser(async (c, session, actor, t) => {
      const slugValue = slug.safeParse(c.req.param('slug'))
      if (!slugValue.success) return manageError(c.env.config, 404, t('not_found'), { home: cataloguePath })
      const currentSlug = slugValue.data
      const copy = artefactLabels(c.env.config)
      return runAction(
        c,
        session,
        t,
        detailPath(currentSlug),
        artefactAction,
        async (input) => {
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
            case 'revoke-all':
              await revokeAllShareLinks(c.env, actor, currentSlug, input.artefactId, input.confirmedCount)
              return { notice: copy.revokedAll }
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
            case 'tags':
              await setArtefactTags(
                c.env,
                actor,
                currentSlug,
                input.tags.trim() ? input.tags.split(',').map((tag) => tag.trim()) : [],
                input.artefactId,
              )
              return { message: 'tagsSaved' }
            case 'restore-revision':
              await restoreRevision(c.env, actor, currentSlug, input.revision, undefined, input.artefactId)
              return { message: 'revisionRestored' }
            case 'create-share': {
              const share = await createShareLink(
                c.env,
                actor,
                { slug: currentSlug, label: input.label || undefined, key: input.key || undefined },
                input.artefactId,
              )
              return { message: 'shareCreated', secret: share.url, artefactId: input.artefactId }
            }
            case 'revoke-share':
              await revokeShareLink(c.env, actor, input.id, currentSlug, input.artefactId)
              return { message: 'shareRevoked' }
            case 'rename':
              await renameArtefact(c.env, actor, currentSlug, input.slug, input.artefactId)
              return { message: 'artefactRenamed', path: detailPath(input.slug) }
            case 'delete':
              await deleteArtefact(c.env, actor, currentSlug, input.artefactId)
              return { message: 'artefactDeleted', path: cataloguePath }
          }
        },
        true,
      )
    }),
  )
}
