import { Hono } from 'hono'
import type { Child } from 'hono/jsx'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { createOwnToken, listOwnTokens, revokeOwnToken } from '../../core/admin'
import { artefactAccessValues, internalAccessValues, requireMember } from '../../core/artefact-access'
import { ArtefactError } from '../../core/artefact-error'
import { maxGroupGrants } from '../../core/artefact-grants'
import { artefactTagMaxLength } from '../../core/artefact-tags'
import {
  AccessConfirmationError,
  canReadArtefact,
  createShareLink,
  deleteArtefact,
  deletedRetentionMs,
  getArtefactDetails,
  getShareLink,
  listDeletedArtefacts,
  listEligibleOwners,
  listInactiveOwners,
  listRedirects,
  listRevisions,
  renameArtefact,
  restoreDeletedArtefact,
  restoreRevision,
  revokeAllShareLinks,
  revokeShareLink,
  setArtefactTags,
  setAudience,
  setRedirects,
  transferArtefact,
} from '../../core/artefacts'
import { catalogueCounts, searchArtefacts } from '../../core/catalogue'
import { galleryPreviewSlugs, previewPrefix } from '../../core/gallery-previews'
import { galleryQueryLimit } from '../../core/gallery-search'
import { groupSlug } from '../../core/groups'
import type { BrowserSession, Member } from '../../core/index'
import { purgeArtefact } from '../../core/purge'
import { artefactPath, maxRedirectPrefix } from '../../core/read-path'
import { encodeFilePath } from '../../core/revision-entry'
import { absoluteTime, time } from '../../dates'
import { GalleryViews, galleryView } from '../../gallery'
import { readForm } from '../../http'
import { type AdminMessage, type AdminTranslate, adminMessages, type CopyLabels, messages } from '../../i18n'
import { roomPath } from '../../reading-room/paths'
import { TagChips } from '../../tag-chips'
import { manageError } from '../access'
import { requireBrowserSession } from '../login'
import { localClientPath } from '../oauth/local-client'
import { artefactLabels, audienceLabel } from './artefact-labels'
import { InactiveOwners, OwnerTransfer, ownerQuery, ownersPath } from './artefact-owners'
import { AccessSettings, ManagerSettings, maxShareLabelLength, TagSettings } from './artefact-settings'
import { CatalogueResults } from './catalogue-results'
import { CopyField } from './copy'
import { flash } from './flash'
import {
  Action,
  AudienceBadges,
  Badge,
  Fold,
  Notice,
  page,
  pageLink,
  Table,
  type TableColumn,
  type UiContext,
} from './page'

export const adminPages = new Hono<{ Bindings: Runtime }>({
  getPath: (request) => new URL(request.url).pathname,
})

const cataloguePath = '/artefacts'
const deletedPath = '/admin/deleted'
const tokensPath = '/tokens'
const redirectsPath = '/admin/redirects'
const detailPath = (slug: string) => `${cataloguePath}/${slug}`
const connectPath = '/connect'
const hourMs = 60 * 60 * 1_000
const dayMs = 24 * hourMs

const id = z.uuid()
const slug = z
  .string()
  .max(64)
  .refine((value) => artefactPath(`/a/${value}`)?.slug === value)
const visibility = z.enum(['private', 'public'])
const access = z.enum(['private', 'internal', 'groups', 'shared', 'public'])
const groupGrants = z
  .string()
  .transform((value) =>
    value.split(/\r\n?|\n/).flatMap((line) => {
      const grant = line.trim()
      return grant ? [grant.split(/\s+/)] : []
    }),
  )
  .pipe(z.array(z.tuple([z.string().regex(groupSlug), z.enum(artefactAccessValues)])).max(maxGroupGrants))
  .transform((grants) => grants.map(([group, access]) => ({ group, access })))
const revision = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .transform(Number)
  .pipe(z.int().positive())
const prefix = z.string().max(maxRedirectPrefix)
const maxNameLength = 120
const confirmedCount = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .transform(Number)
  .pipe(z.int().nonnegative())
const transferFields = { artefactId: id, expectedOwnerId: id, newOwnerId: id }
const inactiveOwnerAction = z.strictObject({ action: z.literal('transfer'), slug, ...transferFields })
const artefactAction = z.discriminatedUnion('action', [
  z
    .strictObject({
      action: z.literal('access'),
      visibility,
      internalAccess: z.enum(internalAccessValues),
      groups: groupGrants.optional(),
      grantSnapshot: z.string().min(1).optional(),
      artefactId: id,
    })
    .refine(({ groups, grantSnapshot }) => groups === undefined || grantSnapshot !== undefined),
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
  z.strictObject({ action: z.enum(['reveal-share', 'revoke-share']), id, artefactId: id }),
  z.strictObject({ action: z.literal('rename'), slug, artefactId: id }),
  z.strictObject({ action: z.literal('delete'), artefactId: id }),
])
const deletedAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('restore'), slug, artefactId: id }),
  z.strictObject({ action: z.literal('purge'), slug, id }),
])
const tokenAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), name: z.string().trim().min(1).max(maxNameLength) }),
  z.strictObject({ action: z.literal('revoke'), id }),
])
const redirectAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), fromPrefix: prefix, toPrefix: prefix }),
  z.strictObject({ action: z.literal('remove'), fromPrefix: prefix }),
])

type BrowserHandler = (
  c: UiContext,
  session: BrowserSession,
  actor: Member,
  t: AdminTranslate,
) => Promise<Response>
// `recorded`: the action committed. Returned results default to true; refusals and repeatable steps pass false.
type ActionResult = ({ message: AdminMessage } | { notice: string }) & {
  path?: string
  secret?: string
  artefactId?: string
  recorded?: boolean
}

function browserRoute(
  minimum: 'member' | 'internal' | 'admin',
  handler: BrowserHandler,
  hideForbidden: boolean,
) {
  return async (c: UiContext) => {
    const t = adminMessages(c.env.config.locale)
    const session = await requireBrowserSession(c.req.raw, c.env)
    if (session instanceof Response) return session
    // Pending members land on the Manage home, which explains that approval is required.
    if (session.member.status === 'pending' && c.req.method === 'GET') return c.redirect('/', 303)
    try {
      requireMember(session.member, minimum)
      return await handler(c, session, session.member, t)
    } catch (error) {
      if (!(error instanceof ArtefactError)) throw error
      const status =
        error.code === 'not_found' || (hideForbidden && error.code === 'forbidden')
          ? 404
          : error.code === 'forbidden'
            ? 403
            : error.code === 'conflict'
              ? 409
              : 400
      return manageError(c.env.config, status, t(status === 404 ? 'not_found' : error.code), {
        home: '/artefacts',
      })
    }
  }
}

export function browser(minimum: 'member' | 'internal' | 'admin', handler: BrowserHandler) {
  return browserRoute(minimum, handler, false)
}

export function artefactBrowser(handler: BrowserHandler) {
  return browserRoute('member', handler, true)
}

async function runAction<S extends z.ZodType>(
  c: UiContext,
  session: BrowserSession,
  t: AdminTranslate,
  path: string,
  schema: S,
  run: (input: z.output<S>) => Promise<ActionResult>,
  detail = false,
) {
  const form = await readForm(c.req.raw)
  if (!form) return manageError(c.env.config, 400, t('malformed'), { home: '/artefacts' })
  const parsed = schema.safeParse(Object.fromEntries(form))
  if (!parsed.success) return manageError(c.env.config, 400, t('malformed'), { home: '/artefacts' })
  let result: ActionResult
  try {
    result = await run(parsed.data)
  } catch (error) {
    if (error instanceof AccessConfirmationError) {
      const notice = artefactLabels(c.env.config).revokeCountChanged(error.activeLinks)
      return flash(c, session, path, notice)
    }
    if (
      !(error instanceof ArtefactError) ||
      error.code === 'forbidden' ||
      (detail && error.code === 'not_found')
    )
      throw error
    result = { message: error.code, recorded: false }
  }
  const { secret, artefactId, recorded = true } = result
  const notice = 'notice' in result ? result.notice : t(result.message)
  return flash(c, session, result.path ?? path, notice, { secret, artefactId, recorded })
}

async function afterAccessChange(runtime: Runtime, actor: Member, slug: string, artefactId: string) {
  try {
    return (await canReadArtefact(runtime, actor, slug, artefactId)) ? detailPath(slug) : cataloguePath
  } catch (error) {
    // The change is already recorded; a failed redirect lookup must not invite a second submission.
    console.error('Forge redirect access check unavailable', error instanceof Error ? error.name : 'unknown')
    return cataloguePath
  }
}

function table(columns: TableColumn[], rows: Child[], t: AdminTranslate) {
  if (rows.length === 0) return <p class="forge-empty">{t('noResults')}</p>
  return <Table columns={columns}>{rows}</Table>
}

export function nextPage(
  path: string,
  cursor: string | undefined,
  label: string,
  params?: URLSearchParams,
  key = 'cursor',
) {
  if (!cursor) return null
  const query = new URLSearchParams(params)
  query.set(key, cursor)
  return pageLink(`${path}?${query}`, label)
}

adminPages.get(
  cataloguePath,
  browser('member', async (c, session, actor, t) => {
    const rawVisibility = c.req.query('visibility')
    const { data: selected, success } = access.safeParse(rawVisibility)
    if (rawVisibility && !success)
      return manageError(c.env.config, 400, t('malformed'), { home: '/artefacts' })
    const { searchParams } = new URL(c.req.url)
    const [{ artefacts, query: q, tag, continued, nextCursor }, counts] = await Promise.all([
      searchArtefacts(c.env, actor, searchParams, selected, c.req.query('cursor')),
      catalogueCounts(c.env, actor),
    ])
    const previews = await galleryPreviewSlugs(
      c.env,
      artefacts.map((entry) => entry.slug),
      actor,
    )
    const rawView = c.req.query('view')
    const view = galleryView(rawView)
    const params = new URLSearchParams()
    if (q) params.set('q', q)
    if (selected) params.set('visibility', selected)
    if (tag) params.set('tag', tag)
    if (rawView === view) params.set('view', view)
    const { config } = c.env
    const empty = nextCursor ? 'noNewMatches' : continued ? 'noMoreResults' : 'noResults'
    return page(
      c,
      session,
      t('artefacts'),
      <>
        <div class="forge-toolbar">
          <form class="forge-action" method="get">
            <label>
              {t('searchQuery')} <input type="search" name="q" value={q} maxlength={galleryQueryLimit} />
            </label>
            <label class="forge-tag-filter">
              {t('tagFilter')} <input type="text" name="tag" value={tag} maxlength={artefactTagMaxLength} />
            </label>
            {selected && <input type="hidden" name="visibility" value={selected} />}
            {rawView === view && <input type="hidden" name="view" value={view} />}
            <button class="forge-button forge-button--primary" type="submit">
              {t('search')}
            </button>
          </form>
        </div>
        <div class="forge-toolbar">
          <nav class="forge-filters" aria-label={t('visibility')}>
            {(['all', ...access.options] as const).map((choice) => {
              const query = new URLSearchParams(params)
              if (choice === 'all') query.delete('visibility')
              else query.set('visibility', choice)
              return (
                <a
                  class="forge-filters__link"
                  href={query.size ? `${cataloguePath}?${query}` : cataloguePath}
                  aria-current={choice === (selected ?? 'all') ? 'page' : undefined}
                >
                  {audienceLabel(config, t, choice)}
                  {counts && (
                    <>
                      {' '}
                      <span class="forge-filters__count">{counts[choice]}</span>
                    </>
                  )}
                </a>
              )
            })}
          </nav>
          <GalleryViews path={cataloguePath} params={params} view={view} labels={messages(config).views} />
        </div>
        <CatalogueResults
          artefacts={artefacts}
          previews={previews}
          config={config}
          t={t}
          view={view}
          next={nextPage(cataloguePath, nextCursor, t('next'), params)}
          empty={t(empty)}
        />
      </>,
    )
  }),
)

adminPages.get(
  '/artefacts/:slug',
  artefactBrowser(async (c, session, actor, t) => {
    const slugValue = slug.safeParse(c.req.param('slug'))
    if (!slugValue.success) return manageError(c.env.config, 404, t('not_found'), { home: '/artefacts' })
    const currentSlug = slugValue.data
    const path = detailPath(currentSlug)
    const fileCursor = c.req.query('files')
    const revisionCursor = c.req.query('revisions')
    const artefact = await getArtefactDetails(c.env, actor, currentSlug, fileCursor)
    const query = ownerQuery(c.req.query('ownerQuery'))
    const [history, previews, eligible] = await Promise.all([
      listRevisions(c.env, actor, currentSlug, revisionCursor, artefact.id),
      galleryPreviewSlugs(c.env, [currentSlug], actor),
      artefact.canTransfer ? listEligibleOwners(c.env, actor, currentSlug, artefact.id, query) : undefined,
    ])
    const canWrite = artefact.access !== 'reader'
    const { config } = c.env
    const copyLabels = messages(config)
    const { detail: labels } = copyLabels
    const audience = artefactLabels(config)
    const params = new URLSearchParams()
    if (fileCursor) params.set('files', fileCursor)
    if (revisionCursor) params.set('revisions', revisionCursor)
    const pageParams = query && artefact.canTransfer ? new URLSearchParams(params) : params
    if (pageParams !== params) pageParams.set('ownerQuery', query)
    const readBase = `${config.readOrigin}/a/${currentSlug}/`
    return page(
      c,
      session,
      artefact.title,
      <>
        <div class="forge-detail__meta">
          <AudienceBadges config={config} scope={artefact.scope} shared={artefact.shared} t={t} />
          <span>
            {audience.owner}: {artefact.owner.name}{' '}
            {!artefact.owner.active && <Badge variant="warn">{audience.inactive}</Badge>}
          </span>
          <span>
            {audience.accessLevel}: {audience.levels[artefact.access]}
          </span>
          <span>
            v{artefact.revision}
            {artefact.revisionMeta && (
              <>
                {' '}
                {labels.by} {artefact.revisionMeta.author} · {time(config, artefact.revisionMeta.createdAt)}
              </>
            )}
          </span>
          <span>
            {t('updated')} {time(config, artefact.updatedAt)}
          </span>
          {artefact.revisionMeta && (
            <span>
              {labels.fileCount(
                artefact.revisionMeta.fileCount === 201 ? '200+' : artefact.revisionMeta.fileCount,
              )}
            </span>
          )}
          <TagChips tags={artefact.tags} />
        </div>
        <div class="forge-detail__actions">
          <a class="forge-button forge-button--primary" href={artefact.url}>
            {t('open')}
          </a>
          <a class="forge-button" href={roomPath(currentSlug)}>
            {audience.readingRoom}
          </a>
          <CopyField value={artefact.url} labels={{ ...copyLabels, copy: labels.copyAddress }} />
        </div>
        <div class="forge-detail">
          <div class="forge-detail__main">
            {previews.has(currentSlug) && (
              <img
                class="forge-detail__preview"
                src={`${previewPrefix}${currentSlug}`}
                alt=""
                width="1600"
                height="900"
                decoding="async"
              />
            )}
            <h2>{t('files')}</h2>
            {table(
              [t('file'), { secondary: t('type') }, t('size')],
              artefact.files.map((file) => (
                <tr>
                  <td title={file.path}>
                    <a href={readBase + encodeFilePath(file.path)}>
                      <code>{file.path}</code>
                    </a>
                    {file.path === artefact.entryPath && (
                      <>
                        {' '}
                        <Badge variant="entry">{labels.entryPage}</Badge>
                      </>
                    )}
                  </td>
                  <td class="forge-col--secondary" title={file.type}>
                    {file.type}
                  </td>
                  <td>{file.size}</td>
                </tr>
              )),
              t,
            )}
            {nextPage(path, artefact.nextCursor, t('nextFiles'), pageParams, 'files')}
            <h2>{t('revisions')}</h2>
            {history.revisions.length ? (
              // biome-ignore lint/a11y/noRedundantRoles: Safari removes unstyled lists from the accessibility tree.
              <ol class="forge-versions" role="list">
                {history.revisions.map((entry) => {
                  const isCurrent = entry.number === artefact.revision
                  const message = entry.message
                  return (
                    <li class="forge-version">
                      <div>
                        <strong>{labels.version(entry.number)}</strong>
                        {isCurrent && (
                          <>
                            {' '}
                            <Badge variant="current">{t('currentRevision')}</Badge>
                          </>
                        )}
                        {message &&
                          (message.length > 160 ? (
                            <>
                              <p>{message.slice(0, 160).toWellFormed()}…</p>
                              <details>
                                <summary>{labels.fullMessage}</summary>
                                <p>{message}</p>
                              </details>
                            </>
                          ) : (
                            <p>{message}</p>
                          ))}
                        <p class="forge-detail__meta">
                          {time(config, entry.createdAt)} · {entry.author}
                        </p>
                      </div>
                      {canWrite && !isCurrent && (
                        <Action
                          action="restore-revision"
                          label={t('restoreRevision')}
                          path={path}
                          fields={{ revision: entry.number, artefactId: artefact.id }}
                        />
                      )}
                    </li>
                  )
                })}
              </ol>
            ) : (
              <p class="forge-empty">{t('noResults')}</p>
            )}
            {nextPage(path, history.nextCursor, t('nextRevisions'), pageParams, 'revisions')}
          </div>
          <aside class="forge-detail__aside" aria-label={labels.settings}>
            <AccessSettings {...{ config, artefact, path, t }} />
            {eligible && (
              <section class="forge-panel-card">
                <h2>{audience.transfer}</h2>
                <OwnerTransfer {...{ config, t, artefact, query, params, path }} owners={eligible.owners} />
              </section>
            )}
            {canWrite && <TagSettings {...{ config, artefact, path, t }} />}
            {artefact.access === 'manager' && (
              <ManagerSettings {...{ config, artefact, path, t }} customKeys={actor.role === 'admin'} />
            )}
          </aside>
        </div>
      </>,
      {
        flashArtefactId: artefact.id,
        beforeTitle: (
          <nav class="forge-breadcrumb" aria-label={labels.breadcrumb}>
            <a href={cataloguePath}>{t('artefacts')}</a>
            <span aria-hidden="true"> › </span>
            <span aria-current="page">{currentSlug}</span>
          </nav>
        ),
      },
    )
  }),
)

adminPages.post(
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
            await setAudience(
              c.env,
              actor,
              currentSlug,
              {
                visibility: input.visibility,
                internalAccess: input.internalAccess,
                groups: input.groups,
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
          case 'reveal-share': {
            const share = await getShareLink(c.env, actor, input.id, currentSlug, input.artefactId)
            // Revealing again is safe, so a failed notice keeps the 503.
            return {
              message: 'shareRevealed',
              secret: share.url,
              artefactId: input.artefactId,
              recorded: false,
            }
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

adminPages.get(
  ownersPath,
  browser('admin', async (c, session, actor, t) => {
    const cursor = c.req.query('cursor')
    const { config } = c.env
    const { artefacts, nextCursor } = await listInactiveOwners(c.env, actor, cursor)
    const selected = c.req.query('ownerFor')
    const target = artefacts.find(({ slug }) => slug === selected)
    const query = ownerQuery(c.req.query('ownerQuery'))
    const owners = target
      ? (await listEligibleOwners(c.env, actor, target.slug, target.id, query)).owners
      : []
    return page(
      c,
      session,
      artefactLabels(config).inactiveOwners,
      <>
        <InactiveOwners {...{ config, t, artefacts, selected, owners, query, cursor }} />
        {nextPage(ownersPath, nextCursor, t('next'))}
      </>,
    )
  }),
)

adminPages.post(
  ownersPath,
  browser('admin', (c, session, actor, t) => {
    const cursor = c.req.query('cursor')
    const path = cursor ? `${ownersPath}?${new URLSearchParams({ cursor })}` : ownersPath
    return runAction(c, session, t, path, inactiveOwnerAction, async (input) => {
      await transferArtefact(
        c.env,
        actor,
        input.slug,
        input.newOwnerId,
        input.expectedOwnerId,
        input.artefactId,
      )
      return { notice: artefactLabels(c.env.config).ownershipTransferred }
    })
  }),
)

adminPages.get(
  deletedPath,
  browser('admin', async (c, session, actor, t) => {
    const now = Date.now()
    const cursor = c.req.query('cursor')
    const actionPath = cursor ? `${deletedPath}?${new URLSearchParams({ cursor })}` : deletedPath
    const { artefacts, nextCursor } = await listDeletedArtefacts(c.env, actor, cursor, now)
    const { adminSheets, confirmation } = messages(c.env.config)
    return page(
      c,
      session,
      t('deleted'),
      <>
        <Notice config={c.env.config} tone="warn">
          <p>{t('purgeHelp')}</p>
        </Notice>
        {table(
          [t('title'), { folded: t('deletedAt') }, { folded: t('status') }, t('actions')],
          artefacts.map((entry) => {
            const deletedAt = time(c.env.config, entry.deletedAt)
            const title = entry.title?.trim()
            const deadline = entry.deletedAt === null ? null : entry.deletedAt + deletedRetentionMs
            const remaining = deadline === null ? 0 : deadline - now
            const unit = remaining >= dayMs ? 'day' : 'hour'
            const quantity = Math.floor(remaining / (unit === 'day' ? dayMs : hourMs))
            const status = (
              <>
                <Badge variant={entry.purging ? 'warn' : entry.restorable ? 'ok' : 'muted'}>
                  {t(entry.purging ? 'purging' : entry.restorable ? 'restorable' : 'expired')}
                </Badge>
                {entry.restorable && (
                  <small class="forge-admin-meta" title={absoluteTime(c.env.config, deadline)}>
                    {adminSheets.restoreWindow(quantity, unit)}
                  </small>
                )}
              </>
            )
            return (
              <tr>
                <td title={title || entry.slug}>
                  {title && <strong>{title}</strong>}
                  <code class="forge-admin-meta">{entry.slug}</code>
                  <Fold label={t('deletedAt')}>{deletedAt}</Fold>
                  <Fold>{status}</Fold>
                </td>
                <td class="forge-col--folded">{deletedAt}</td>
                <td class="forge-col--folded">{status}</td>
                <td>
                  <div class="forge-row-actions">
                    {entry.restorable && (
                      <Action
                        path={actionPath}
                        action="restore"
                        label={t('restoreDeleted')}
                        fields={{ slug: entry.slug, artefactId: entry.id }}
                      />
                    )}
                    <Action
                      path={actionPath}
                      action="purge"
                      variant="danger"
                      label={t(entry.purging ? 'resumePurge' : 'purge')}
                      fields={{ id: entry.id, slug: entry.slug }}
                      confirm={
                        entry.purging
                          ? undefined
                          : {
                              title: confirmation.purgeTitle(entry.title?.trim() || entry.slug),
                              body: confirmation.purgeBody,
                              label: confirmation.purgeLabel,
                              cancel: confirmation.cancel,
                            }
                      }
                    />
                  </div>
                </td>
              </tr>
            )
          }),
          t,
        )}
        {nextPage(deletedPath, nextCursor, t('next'))}
      </>,
    )
  }),
)

adminPages.post(
  deletedPath,
  browser('admin', (c, session, actor, t) => {
    const cursor = c.req.query('cursor')
    const path = cursor ? `${deletedPath}?${new URLSearchParams({ cursor })}` : deletedPath
    return runAction(c, session, t, path, deletedAction, async (input) => {
      if (input.action === 'restore') {
        await restoreDeletedArtefact(c.env, actor, input.slug, input.artefactId)
        return { message: 'artefactRestored', path: detailPath(input.slug) }
      }
      const { done } = await purgeArtefact(c.env, actor, input.id, input.slug)
      // A purge step resumes safely, so a failed notice keeps the 503.
      return { message: done ? 'purgeDone' : 'purgePending', recorded: false }
    })
  }),
)

adminPages.get(
  tokensPath,
  browser('internal', async (c, session, actor, t) => {
    const cursor = c.req.query('cursor')
    const actionPath = cursor ? `${tokensPath}?${new URLSearchParams({ cursor })}` : tokensPath
    const { tokens, nextCursor } = await listOwnTokens(c.env.env.DB, actor.id, cursor)
    const { adminSheets, confirmation, legacy } = messages(c.env.config)
    return page(
      c,
      session,
      t('tokens'),
      <>
        <p class="forge-admin-meta">
          {t('connectHint')} <a href={connectPath}>{t('connect')}</a>
        </p>
        {tokens.length ? (
          <Table
            columns={[
              t('ownCredentialName'),
              { folded: t('ownCredentialPrefix') },
              { folded: t('created') },
              { folded: t('lastUsed') },
              { folded: t('status') },
              t('actions'),
            ]}
          >
            {tokens.map((token) => {
              const prefix = <code>{token.prefix}…</code>
              const created = time(c.env.config, token.createdAt)
              const lastUsed =
                token.lastUsedAt === null ? t('neverUsed') : time(c.env.config, token.lastUsedAt)
              const active = token.revokedAt === null
              const status = (
                <>
                  <Badge variant={active ? 'ok' : 'muted'}>{active ? legacy.active : legacy.revoked}</Badge>
                  {!active && (
                    <small class="forge-admin-meta">
                      {t('revokedOn')} {time(c.env.config, token.revokedAt)}
                    </small>
                  )}
                </>
              )
              return (
                <tr key={token.id}>
                  <td title={token.name}>
                    <strong>{token.name}</strong>
                    <Fold>{prefix}</Fold>
                    <Fold label={t('created')}>{created}</Fold>
                    <Fold label={t('lastUsed')}>{lastUsed}</Fold>
                    <Fold>{status}</Fold>
                  </td>
                  <td class="forge-col--folded">{prefix}</td>
                  <td class="forge-col--folded">{created}</td>
                  <td class="forge-col--folded">{lastUsed}</td>
                  <td class="forge-col--folded">{status}</td>
                  <td>
                    {active && (
                      <div class="forge-row-actions">
                        <Action
                          path={actionPath}
                          action="revoke"
                          variant="danger"
                          label={t('revokeCredential')}
                          fields={{ id: token.id }}
                          confirm={{
                            title: adminSheets.revokeTokenTitle(token.name),
                            body: adminSheets.revokeTokenBody,
                            label: t('revokeCredential'),
                            cancel: confirmation.cancel,
                          }}
                        />
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
          </Table>
        ) : (
          <p class="forge-empty">{t('noOwnCredentials')}</p>
        )}
        {nextPage(tokensPath, nextCursor, t('next'))}
      </>,
      {
        lead: t('ownCredentialHelp'),
        actions: (
          <Action
            path={actionPath}
            action="create"
            variant="primary"
            label={t('createCredential')}
            sheet={{
              title: t('createCredential'),
              label: t('createCredential'),
              cancel: confirmation.cancel,
            }}
          >
            <label>
              {t('ownCredentialName')} <input name="name" required maxlength={maxNameLength} />
            </label>
          </Action>
        ),
      },
    )
  }),
)

adminPages.post(
  tokensPath,
  browser('internal', (c, session, actor, t) =>
    runAction(c, session, t, tokensPath, tokenAction, async (input) => {
      const { DB: db } = c.env.env
      if (input.action === 'create') {
        const issuer = { id: actor.id, generation: session.generation }
        const secret = await createOwnToken(db, issuer, input.name, Date.now())
        return secret ? { message: 'ownCredentialCreated', secret } : { message: 'conflict', recorded: false }
      }
      const revoked = await revokeOwnToken(db, actor.id, input.id, Date.now())
      return { message: revoked ? 'ownCredentialRevoked' : 'not_found', recorded: revoked }
    }),
  ),
)

adminPages.get(
  redirectsPath,
  browser('admin', async (c, session, actor, t) => {
    const cursor = c.req.query('cursor')
    const actionPath = cursor ? `${redirectsPath}?${new URLSearchParams({ cursor })}` : redirectsPath
    const { redirects, nextCursor } = await listRedirects(c.env, actor, cursor)
    const { adminSheets, confirmation } = messages(c.env.config)
    return page(
      c,
      session,
      t('redirects'),
      <div class="forge-admin-split">
        <aside class="forge-admin-panel forge-admin-panel--first" aria-labelledby="new-redirect">
          <h2 id="new-redirect">{t('newRedirect')}</h2>
          <Action action="add" variant="primary" label={t('addRedirect')}>
            <div>
              <label>
                {t('fromPrefix')}
                <input
                  name="fromPrefix"
                  required
                  maxlength={maxRedirectPrefix}
                  placeholder="/a/old/"
                  aria-describedby="redirect-from-hint"
                />
              </label>
              <small class="forge-admin-meta" id="redirect-from-hint">
                {t('redirectFromHint')}
              </small>
            </div>
            <div>
              <label>
                {t('toPrefix')}
                <input
                  name="toPrefix"
                  required
                  maxlength={maxRedirectPrefix}
                  placeholder="/a/new/"
                  aria-describedby="redirect-to-hint"
                />
              </label>
              <small class="forge-admin-meta" id="redirect-to-hint">
                {t('redirectToHint')}
              </small>
            </div>
          </Action>
        </aside>
        <section aria-label={t('redirects')}>
          {redirects.length ? (
            <Table columns={[t('redirectRoute'), { folded: t('createdBy') }, t('actions')]}>
              {redirects.map((entry) => {
                const creator = (
                  <>
                    {entry.creatorName && <>{entry.creatorName} · </>}
                    {time(c.env.config, entry.createdAt)}
                  </>
                )
                return (
                  <tr key={entry.fromPrefix}>
                    <td>
                      <div class="forge-redirect-route">
                        <code>{entry.fromPrefix}</code>
                        <span aria-hidden="true">→</span>
                        <span class="forge-sr-only">{t('redirectTo')}</span>
                        <code>{entry.toPrefix}</code>
                      </div>
                      <Fold label={t('createdBy')}>{creator}</Fold>
                    </td>
                    <td class="forge-col--folded">{creator}</td>
                    <td>
                      <div class="forge-row-actions">
                        <Action
                          action="remove"
                          path={actionPath}
                          variant="danger"
                          label={t('removeRedirect')}
                          fields={{ fromPrefix: entry.fromPrefix }}
                          confirm={{
                            title: adminSheets.removeRedirectTitle(entry.fromPrefix),
                            body: adminSheets.removeRedirectBody,
                            label: t('removeRedirect'),
                            cancel: confirmation.cancel,
                          }}
                        />
                      </div>
                    </td>
                  </tr>
                )
              })}
            </Table>
          ) : (
            <p class="forge-empty">{t('noRedirects')}</p>
          )}
          {nextPage(redirectsPath, nextCursor, t('next'))}
        </section>
      </div>,
      { lead: t('redirectHelp') },
    )
  }),
)

adminPages.post(
  redirectsPath,
  browser('admin', (c, session, actor, t) =>
    runAction(c, session, t, redirectsPath, redirectAction, async (input) => {
      if (input.action === 'add') {
        await setRedirects(c.env, actor, {
          add: [{ fromPrefix: input.fromPrefix, toPrefix: input.toPrefix }],
          remove: [],
        })
        return { message: 'redirectSaved' }
      }
      await setRedirects(c.env, actor, { add: [], remove: [input.fromPrefix] })
      return { message: 'redirectRemoved' }
    }),
  ),
)

function ConnectClient({
  labels,
  name,
  kind,
  steps,
  open,
}: {
  labels: CopyLabels
  name: string
  kind: string
  steps: readonly (readonly [instruction: Child, snippet?: string])[]
  open?: boolean
}) {
  return (
    <details class="forge-connect-client" name="forge-client" open={open}>
      <summary>
        {name} <small>{kind}</small>
      </summary>
      <ol class="forge-steps">
        {steps.map(([instruction, snippet]) => (
          <li>
            {instruction}
            {snippet && <CopyField value={snippet} labels={labels} block />}
          </li>
        ))}
      </ol>
    </details>
  )
}

adminPages.get(
  connectPath,
  browser('member', async (c, session, _actor, t) => {
    const origin = c.env.config.manageOrigin
    const labels = messages(c.env.config)
    const url = `${origin}/mcp`
    const omp = {
      type: 'http',
      url,
      oauth: {
        clientId: origin + localClientPath,
        redirectUri: 'http://127.0.0.1:3000/callback',
      },
    }
    const variable = 'FORGE_API_TOKEN'
    return page(
      c,
      session,
      t('connect'),
      <>
        <section class="forge-connect-endpoint" aria-labelledby="connect-endpoint">
          <h2 id="connect-endpoint">{t('endpoint')}</h2>
          <CopyField value={url} labels={labels} />
          <p>{t('endpointNote')}</p>
        </section>
        <section aria-labelledby="connect-clients">
          <h2 id="connect-clients">{t('yourClient')}</h2>
          <ConnectClient
            labels={labels}
            name="claude.ai"
            kind={t('clientWeb')}
            steps={[
              [
                <ul>
                  <li>{t('claudeAiIndividual')}</li>
                  <li>{t('claudeAiTeam')}</li>
                </ul>,
              ],
              [t('claudeAiAuthorize')],
            ]}
          />
          <ConnectClient
            labels={labels}
            name="Claude Desktop"
            kind={t('clientDesktop')}
            steps={[[t('claudeDesktop')]]}
          />
          <ConnectClient
            labels={labels}
            name="Claude Code"
            kind={t('clientTerminal')}
            steps={[
              [t('claudeCodeRun'), `claude mcp add --transport http forge ${url}`],
              [t('claudeCodeAuthorize')],
            ]}
            open
          />
          <ConnectClient
            labels={labels}
            name="Codex"
            kind={t('clientTerminal')}
            steps={[[t('codex'), `codex mcp add forge --url ${url}\ncodex mcp login forge`]]}
          />
          <ConnectClient
            labels={labels}
            name="OMP"
            kind={t('clientTerminal')}
            steps={[
              [t('ompConfig'), JSON.stringify({ mcpServers: { forge: omp } }, null, 2)],
              [t('ompReload')],
              [t('ompAuthorize')],
            ]}
          />
          <ConnectClient
            labels={labels}
            name="Hermes"
            kind={t('clientRobot')}
            steps={[
              [t('hermesCredentials')],
              [t('hermesEnv'), `${variable}=…`],
              [
                t('hermesConfig'),
                `mcp_servers:\n  forge:\n    url: ${JSON.stringify(url)}\n    headers:\n      Authorization: "Bearer \${${variable}}"`,
              ],
            ]}
          />
        </section>
        <Notice config={c.env.config} tone="info" title={t('verifyConnection')}>
          <p>{t('verifyAgent')}</p>
        </Notice>
      </>,
    )
  }),
)
