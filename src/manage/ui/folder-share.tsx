import type { Hono } from 'hono'
import type { Child } from 'hono/jsx'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { ArtefactError } from '../../core/artefact-error'
import { searchArtefacts } from '../../core/catalogue'
import { folderGroup } from '../../core/folder-settings'
import { folderFamily, readableFolders } from '../../core/folders'
import {
  type FolderClient,
  reviewGroupShare,
  shareableDocuments,
  shareWithGroup,
} from '../../core/group-share'
import {
  type ChosenDocument,
  maxSharedDocuments,
  type ReviewedDocument,
} from '../../core/group-share-recipient'
import type { BrowserSession } from '../../core/index'
import type { OperationContext } from '../../core/operation'
import type { AdminTranslate } from '../../i18n'
import { roomPath } from '../../reading-room/paths'
import { readAction, sessionOperation } from './admin-browser'
import { chosenField, clientMark, formLimit, reviewedField, step } from './folder-share-form'
import { folderShareLabels } from './folder-share-labels'
import { documentKinds, folderHref, folderName, folderShareHref, sharePath } from './folders'
import { Action, AudienceBadges, Notice, page, pageLink, Table, type UiContext } from './page'

// Sharing documents from a folder, in up to three requests: choose, review, confirm. Only the last one
// writes (`shareWithGroup`), and each is an operation of its own that decides again. The folder gives the
// group to name and the documents to offer, never an access.

type Step = {
  c: UiContext
  session: BrowserSession
  t: AdminTranslate
  runtime: Runtime
  operation: OperationContext
  tag: string
}

async function folderPage(
  { c, session, runtime, operation: { actor }, tag }: Step,
  { title, lead }: { title: string; lead?: string },
  content: Child,
) {
  const { config } = c.env
  const folders = await readableFolders(runtime, actor)
  const folder = folders.find((folder) => folder.tag === tag)
  if (!folder) throw new ArtefactError('not_found', 'Folder not found')
  return page(c, session, title, content, {
    actor,
    folders,
    scope: { folder: tag },
    lead,
    beforeTitle: pageLink(folderHref(folder), folderName(config, folder)),
  })
}

// A folder nobody can share from yet, and why.
function noRecipient(request: Step, reason: string) {
  const { config } = request.c.env
  const { actor } = request.operation
  const labels = folderShareLabels(config)
  return folderPage(
    request,
    { title: labels.title },
    <Notice config={config} tone="info">
      <p>{reason}</p>
      {(isDelegated(actor) ? actor.delegated.admin : actor.role === 'admin') && (
        <a class="forge-button" href="/admin/folders">
          {labels.setGroup}
        </a>
      )}
    </Notice>,
  )
}

async function choose(
  request: Step,
  { cursor, notice, documents = [] }: { cursor?: string; notice?: string; documents?: { id: string }[] } = {},
) {
  const { c, t, runtime, operation, tag } = request
  const { actor } = operation
  const { config } = c.env
  const labels = folderShareLabels(config)
  const group = await folderGroup(runtime, actor, tag)
  if (group === null) return noRecipient(request, labels.noGroup)
  const { artefacts, changed, nextCursor } = await searchArtefacts(
    runtime,
    actor,
    new URLSearchParams({ facet: tag }),
    undefined,
    cursor,
  )
  const offered = await shareableDocuments(
    runtime,
    actor,
    group,
    artefacts.map(({ id }) => id),
  )
  if (!offered) return noRecipient(request, labels.closedGroup)
  const { name, shareable } = offered
  const checked = new Set(documents.map(({ id }) => id))
  const href = folderShareHref(tag)
  return folderPage(
    request,
    { title: name ? labels.titleFor(name) : labels.title, lead: labels.lead },
    <>
      {notice && (
        <Notice config={config} tone="warn">
          {notice}
        </Notice>
      )}
      {changed ? (
        <Notice config={config} tone="info">
          <p>{t('catalogueChanged')}</p>
          <a class="forge-button" href={href}>
            {t('catalogueRestart')}
          </a>
        </Notice>
      ) : (
        <form class="forge-choice" method="post" action={sharePath}>
          <input type="hidden" name="facet" value={tag} />
          <input type="hidden" name="client" value={await clientMark({ tag, group })} />
          {cursor && <input type="hidden" name="cursor" value={cursor} />}
          <fieldset aria-describedby="share-limit">
            <legend>{labels.choose}</legend>
            <p id="share-limit">{shareable.size ? labels.limit : labels.nothingToShare}</p>
            {artefacts.map(({ id, slug, title, tags, level }) => (
              <label>
                <input
                  type="checkbox"
                  name="documents"
                  value={chosenField({ id, slug })}
                  disabled={!shareable.has(id)}
                  checked={shareable.has(id) && checked.has(id)}
                />
                <span>
                  {title} <small>{documentKinds(config, tags)}</small> <AudienceBadges level={level} t={t} />
                  {!shareable.has(id) && (
                    <>
                      {' '}
                      <small>{labels.cannotShare}</small>
                    </>
                  )}
                </span>
              </label>
            ))}
          </fieldset>
          {shareable.size > 0 && (
            <div class="forge-choice__actions">
              <button class="forge-button forge-button--primary" type="submit" name="action" value="review">
                {labels.review}
              </button>
            </div>
          )}
        </form>
      )}
      {nextCursor && pageLink(`${href}&cursor=${encodeURIComponent(nextCursor)}`, t('next'))}
    </>,
  )
}

async function review(request: Step, recipient: FolderClient, documents: ChosenDocument[]) {
  const { c, t, runtime, operation, tag } = request
  const { config } = c.env
  const labels = folderShareLabels(config)
  const { name, reviews } = await reviewGroupShare(runtime, operation, recipient, documents)
  const client = name ?? labels.client
  const ready = reviews.filter(({ status }) => status === 'ready').length
  return folderPage(
    request,
    { title: labels.reviewTitle(client), lead: labels.reviewLead },
    <div class="forge-choice__review">
      <Table columns={[labels.document, labels.type, labels.access, labels.effect]}>
        {reviews.map(({ slug, document, ...entry }) => (
          <tr>
            <th scope="row">{document?.title ?? slug}</th>
            <td>{document ? documentKinds(config, document.tags) : '—'}</td>
            <td>{document ? <AudienceBadges level={document.level} t={t} /> : '—'}</td>
            <td>
              {labels.effects[entry.status]}
              {entry.status === 'refused' && `. ${labels.reasons[entry.reason]}`}
            </td>
          </tr>
        ))}
      </Table>
      {!ready && <p role="status">{labels.nothingReady}</p>}
      <div class="forge-choice__actions">
        {ready > 0 && (
          <Action
            action="share"
            label={labels.confirm(ready, client)}
            variant="primary"
            path={sharePath}
            fields={{ facet: tag, client: await clientMark(recipient) }}
          >
            {reviews.map((entry) => (
              <input
                type="hidden"
                name="documents"
                value={entry.status === 'ready' ? reviewedField(entry.reviewed) : chosenField(entry)}
              />
            ))}
          </Action>
        )}
        <a class="forge-button" href={folderShareHref(tag)}>
          {labels.back}
        </a>
      </div>
    </div>,
  )
}

async function share(
  request: Step,
  recipient: FolderClient,
  documents: (ReviewedDocument | ChosenDocument)[],
) {
  const { c, runtime, operation, tag } = request
  const { config } = c.env
  const labels = folderShareLabels(config)
  const { name, results } = await shareWithGroup(runtime, operation, recipient, documents)
  const count = results.filter(({ status }) => status === 'shared').length
  return folderPage(
    request,
    { title: labels.resultTitle },
    <div class="forge-choice__review">
      <Notice config={config} tone={count === results.length ? 'success' : 'info'}>
        {labels.shared(count, name ?? labels.client)}
      </Notice>
      <Table columns={[labels.document, labels.outcome]}>
        {results.map(({ slug, title, ...entry }) => (
          <tr>
            <th scope="row">{title === null ? slug : <a href={roomPath(slug)}>{title}</a>}</th>
            <td>
              {labels.outcomes[entry.status]}
              {entry.status === 'refused' && `. ${labels.reasons[entry.reason]}`}
            </td>
          </tr>
        ))}
      </Table>
      <div class="forge-choice__actions">
        <a class="forge-button" href={folderHref({ tag, archived: false })}>
          {labels.toFolder}
        </a>
        <a class="forge-button" href={folderShareHref(tag)}>
          {labels.more}
        </a>
      </div>
    </div>,
  )
}

export function registerFolderSharePage(app: Hono<{ Bindings: Runtime }>) {
  const show = sessionOperation(async (c, session, t, run) => {
    const tag = c.req.query('facet') ?? ''
    return run(
      'manage.folder_share',
      (operation, runtime) =>
        choose({ c, session, t, runtime, operation, tag }, { cursor: c.req.query('cursor') }),
      'internal',
    )
  }, true)
  const change = sessionOperation(async (c, session, t, run) => {
    const input = await readAction(c, t, step, 'documents', formLimit)
    if (input instanceof Response) return input
    const { facet: tag, client, documents } = input
    const labels = folderShareLabels(c.env.config)
    // The documents of one confirmation share a context, the one of the first: the application describes
    // groups in no other.
    const [first] = documents
    return run(
      input.action === 'share' ? 'manage.folder_share_confirm' : 'manage.folder_share_review',
      async (operation, runtime) => {
        const request = { c, session, t, runtime, operation, tag }
        if (input.action === 'review' && (!documents.length || documents.length > maxSharedDocuments)) {
          const notice = documents.length ? labels.tooMany : labels.chooseOne
          return choose(request, { cursor: input.cursor, notice, documents })
        }
        const group = await folderGroup(runtime, operation.actor, tag)
        if (!group || (await clientMark({ tag, group })) !== client) {
          c.status(409)
          return choose(request, { notice: labels.groupChanged })
        }
        return input.action === 'share'
          ? share(request, { tag, group }, documents)
          : review(request, { tag, group }, documents)
      },
      'internal',
      first && { id: first.id },
    )
  }, true)
  // Without a family of folders, the page does not exist.
  app.get(sharePath, (c) => (folderFamily(c.env.config.catalogueFacets) ? show(c) : c.notFound()))
  app.post(sharePath, (c) => (folderFamily(c.env.config.catalogueFacets) ? change(c) : c.notFound()))
}
