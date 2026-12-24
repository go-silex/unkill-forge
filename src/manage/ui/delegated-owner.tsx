import type { Hono } from 'hono'
import { z } from 'zod'
import type { Runtime } from '../../config'
import { isContextual } from '../../core/actor-projection'
import { canReadArtefact } from '../../core/artefacts'
import { IneligibleRecipient, transferRecipients, transferToRecipient } from '../../core/delegated-transfer'
import { messages } from '../../i18n'
import { manageError } from '../access'
import { type ActionResult, nextPage, readAction, sessionOperation, settleAction } from './admin-browser'
import { id, slug } from './artefact-actions'
import { artefactLabels } from './artefact-labels'
import { cataloguePath } from './catalogue-page'
import { decoded, reference } from './delegated-access-form'
import { delegatedOwnerLabels } from './delegated-owner-labels'
import { Action, page, pageLink, Table } from './page'

const ownerPage = `${cataloguePath}/:slug/owner`
// The owner a form was shown: a delegated reference, or a local owner from before.
const shown = { artefactId: id, expectedOwnerId: z.string().min(1).max(256) }
// Contextual versions bound neither their references nor their continuations: what a page offers, the next
// request must accept.
const forms = (issued: z.ZodType<string>) => ({
  search: z.strictObject({
    query: z.string().max(100).default(''),
    cursor: issued.optional(),
    'flash-id': z.string().optional(),
  }),
  action: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('transfer'), ...shown, recipient: decoded.pipe(issued) }),
    z.strictObject({ action: z.literal('recover'), ...shown }),
  ]),
})
const contextualForms = forms(z.string().min(1))
const accepted = { '1': forms(reference), '2': contextualForms, '3': contextualForms }

type Handler = Parameters<typeof sessionOperation>[0]

// Delegated only: standalone transfers from the document page, with its local members.
function delegatedOwner(handler: (slug: string, ...rest: Parameters<Handler>) => Promise<Response>) {
  return sessionOperation((c, session, t, run) => {
    const parsed = slug.safeParse(c.req.param('slug'))
    if (c.env.config.authority.mode !== 'delegated' || !parsed.success)
      return Promise.resolve(manageError(c.env.config, 404, t('not_found'), { home: cataloguePath }))
    return handler(parsed.data, c, session, t, run)
  }, true)
}

export function registerDelegatedOwnerPage(app: Hono<{ Bindings: Runtime }>) {
  // Searches the people the application lets the actor see: the operation's one recipient query, which
  // the document page, already using its group query, could not make.
  app.get(
    ownerPage,
    delegatedOwner(async (currentSlug, c, session, t, run) => {
      const { config } = c.env
      const parsed = accepted[config.contractVersion].search.safeParse(
        Object.fromEntries(new URL(c.req.url).searchParams),
      )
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
        const common = delegatedOwnerLabels(config)
        const labels = isContextual(context.actor) ? { ...common, ...common.contextual } : common
        const detail = `${cataloguePath}/${currentSlug}`
        const path = `${detail}/owner`
        const fields = { artefactId: artefact.id, expectedOwnerId: artefact.ownerId }
        const { cancel } = messages(config).confirmation
        return page(
          c,
          session,
          labels.title(artefact.title),
          <>
            <form method="get" action={path} class="forge-action" aria-label={labels.search}>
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
            {nextPage(path, nextCursor, t('next'), new URLSearchParams(query ? { query } : {}))}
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
            beforeTitle: pageLink(detail, labels.back(currentSlug)),
          },
        )
      })
    }),
  )

  app.post(
    ownerPage,
    delegatedOwner(async (currentSlug, c, session, t, run) => {
      const input = await readAction(c, t, accepted[c.env.config.contractVersion].action)
      if (input instanceof Response) return input
      const detail = `${cataloguePath}/${currentSlug}`
      const { artefactId, expectedOwnerId } = input
      return settleAction(
        c,
        session,
        `${detail}/owner`,
        () =>
          run('manage.transfer', async (context, runtime): Promise<ActionResult> => {
            const newOwner = input.action === 'recover' ? 'self' : { subject: input.recipient }
            await transferToRecipient(runtime, context, currentSlug, {
              newOwner,
              expectedOwnerId,
              artefactId,
            })
            let path = cataloguePath
            try {
              // A former owner may keep no access.
              if (await canReadArtefact(runtime, context.actor, currentSlug, artefactId)) path = detail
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
