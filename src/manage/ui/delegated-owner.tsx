import type { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { isDelegated } from '../../core/actor-projection'
import { canReadArtefact } from '../../core/artefacts'
import { IneligibleRecipient, transferRecipients, transferToRecipient } from '../../core/delegated-transfer'
import { messages } from '../../i18n'
import { manageError } from '../access'
import { type ActionResult, nextPage, readAction, sessionOperation, settleAction } from './admin-browser'
import { id, slug } from './artefact-actions'
import { artefactLabels } from './artefact-labels'
import { ownersPath } from './artefact-owners'
import { cataloguePath } from './catalogue-page'
import { decoded } from './delegated-access-form'
import { delegatedOwnerLabels } from './delegated-owner-labels'
import { documentPlace, roomPanelPath } from './document-place'
import { Action, page, pageLink, Table } from './page'

const ownerPage = `${cataloguePath}/:slug/owner`
// The owner a form was shown: a delegated reference, or a local owner from before.
const shown = { artefactId: id, expectedOwnerId: z.string().min(1).max(256) }
// The contract bounds neither its references nor its continuations: what a page offers, the next request
// must accept.
const issued = z.string().min(1)
const search = z.strictObject({
  query: z.string().max(100).default(''),
  cursor: issued.optional(),
  'flash-id': z.string().optional(),
  // Opened from the Details panel, which the transfer then returns to. From the list of owners, it returns to
  // that list: only a room already open has the read session its document needs.
  panel: z.literal('details').optional(),
})
const ownerAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('transfer'), ...shown, recipient: decoded.pipe(issued) }),
  z.strictObject({ action: z.literal('recover'), ...shown }),
])

const ownerPath = (slug: string, panel?: 'details') =>
  panel ? documentPlace(slug, panel).owner : `${cataloguePath}/${slug}/owner`

type Handler = Parameters<typeof sessionOperation>[0]

// Delegated only: standalone transfers from the Details panel, with its local members.
function delegatedOwner(handler: (slug: string, ...rest: Parameters<Handler>) => Promise<Response>) {
  return sessionOperation((c, session, t, run) => {
    const parsed = slug.safeParse(c.req.param('slug'))
    if (c.env.config.authority.mode !== 'delegated' || !parsed.success)
      return Promise.resolve(manageError(c.env.config, 404, t('not_found'), { home: cataloguePath }))
    return handler(parsed.data, c, session, t, run)
  }, true)
}

export function registerDelegatedOwnerPage(app: Hono<{ Bindings: Runtime }>) {
  // Searches the people who may own the document in its context: a page of its own, since a read of the
  // document only asks the application to name its people.
  app.get(
    ownerPage,
    delegatedOwner(async (currentSlug, c, session, t, run) => {
      const { config } = c.env
      const parsed = search.safeParse(Object.fromEntries(new URL(c.req.url).searchParams))
      if (!parsed.success) return manageError(config, 400, t('malformed'), { home: cataloguePath })
      const { query, cursor } = parsed.data
      return run('manage.transfer_recipients', async (context, runtime) => {
        const { artefact, recipients, recoverable, nextCursor } = await transferRecipients(
          runtime,
          context,
          currentSlug,
          query,
          cursor,
        )
        const labels = delegatedOwnerLabels(config)
        const { panel } = parsed.data
        const path = ownerPath(currentSlug, panel)
        const fields = { artefactId: artefact.id, expectedOwnerId: artefact.ownerId }
        const { cancel } = messages(config).confirmation
        return page(
          c,
          session,
          labels.title(artefact.title),
          <>
            <form method="get" action={path} class="forge-action" aria-label={labels.search}>
              {panel && <input type="hidden" name="panel" value={panel} />}
              <label>
                {labels.search} <input type="search" name="query" value={query} maxlength={100} />
              </label>
              <button class="forge-button" type="submit">
                {t('search')}
              </button>
            </form>
            {recipients.length ? (
              <Table columns={[labels.person, labels.action]}>
                {recipients.map(({ subject, label }) => (
                  <tr>
                    <td>
                      <strong dir="auto">{label}</strong>
                      <div class="forge-member-identity">
                        <code>{subject}</code>
                      </div>
                    </td>
                    <td>
                      <Action
                        path={path}
                        action="transfer"
                        label={labels.choose}
                        fields={{ ...fields, recipient: JSON.stringify(subject) }}
                        confirm={{
                          title: labels.confirmTitle(label),
                          body: labels.confirmBody,
                          label: labels.choose,
                          cancel,
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </Table>
            ) : (
              <p class="forge-empty">{labels.empty}</p>
            )}
            {nextPage(
              ownerPath(currentSlug),
              nextCursor,
              t('next'),
              new URLSearchParams({ ...(panel && { panel }), ...(query && { query }) }),
            )}
            {recoverable && (
              <section class="forge-panel-card">
                <h2>{labels.recover}</h2>
                <p>{labels.recoverHelp}</p>
                <Action
                  path={path}
                  action="recover"
                  label={labels.recover}
                  fields={fields}
                  confirm={{
                    title: labels.recoverTitle,
                    body: labels.confirmBody,
                    label: labels.recover,
                    cancel,
                  }}
                />
              </section>
            )}
          </>,
          {
            lead: labels.lead,
            actor: context.actor,
            beforeTitle: pageLink(roomPanelPath(currentSlug, 'details'), labels.back(currentSlug)),
          },
        )
      })
    }),
  )

  app.post(
    ownerPage,
    delegatedOwner(async (currentSlug, c, session, t, run) => {
      const input = await readAction(c, t, ownerAction)
      if (input instanceof Response) return input
      const panel = c.req.query('panel') === 'details' ? 'details' : undefined
      const { artefactId, expectedOwnerId } = input
      return settleAction(
        c,
        session,
        ownerPath(currentSlug, panel),
        () =>
          run('manage.transfer', async (context, runtime): Promise<ActionResult> => {
            const newOwner = input.action === 'recover' ? 'self' : { subject: input.recipient }
            await transferToRecipient(runtime, context, currentSlug, {
              newOwner,
              expectedOwnerId,
              artefactId,
            })
            let path =
              !panel && isDelegated(context.actor) && context.actor.delegated.admin
                ? ownersPath
                : cataloguePath
            try {
              // A former owner may keep no access.
              if (panel && (await canReadArtefact(runtime, context.actor, currentSlug, artefactId)))
                path = documentPlace(currentSlug, panel).view
            } catch (error) {
              // The transfer is already recorded; a failed lookup must not invite a second submission.
              console.error('Forge redirect unavailable', error instanceof Error ? error.name : 'unknown')
            }
            return { notice: artefactLabels(c.env.config).ownershipTransferred, path, actor: context.actor }
          }).catch((error: unknown): ActionResult => {
            if (!(error instanceof IneligibleRecipient)) throw error
            return { notice: delegatedOwnerLabels(c.env.config).ineligible, recorded: false }
          }),
        true,
      )
    }),
  )
}
