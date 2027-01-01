import type { Hono } from 'hono'
import type { Runtime } from '../../config'
import { type OwnerState, ownershipRecovery } from '../../core/ownership-recovery'
import { time } from '../../dates'
import { nextPage, operationBrowser } from './admin-browser'
import { ownersPath } from './artefact-owners'
import { cataloguePath } from './catalogue-page'
import { delegatedOwnerLabels } from './delegated-owner-labels'
import { roomPanelPath } from './document-place'
import { Badge, Fold, page, Table } from './page'

const variants = { effective: 'ok', recover: 'warn', undetermined: 'muted' } as const satisfies Record<
  OwnerState,
  string
>

// Delegated mode only: the state of the recorded owners of one page of documents, for a global
// administrator. Each row leads to the document's own transfer page, which decides again.
const recoveryPage = operationBrowser(
  'manage.ownership_recovery',
  'admin',
  async (c, session, context, t, runtime) => {
    const { config } = c.env
    const { artefacts, nextCursor } = await ownershipRecovery(runtime, context, c.req.query('cursor'))
    const { recovery: labels } = delegatedOwnerLabels(config)
    return page(
      c,
      session,
      labels.title,
      <>
        {artefacts.length ? (
          <Table
            columns={[labels.document, { folded: labels.owner }, { folded: labels.state }, t('actions')]}
          >
            {artefacts.map(({ slug, title, updatedAt, context: stored, state, owner }) => {
              const name = title.trim() || slug
              const recorded = (
                <>
                  {/* Without a name, the reference is what finds the person in the application. */}
                  {owner.name ? <strong dir="auto">{owner.name}</strong> : <code>{owner.reference}</code>}
                </>
              )
              const status = <Badge variant={variants[state]}>{labels.states[state]}</Badge>
              return (
                <tr>
                  <td>
                    <a href={roomPanelPath(slug, 'details')}>{name}</a>
                    <small class="forge-admin-meta">
                      {t('updated')} {time(config, updatedAt)}
                    </small>
                    <Fold label={labels.owner}>{recorded}</Fold>
                    <Fold>{status}</Fold>
                  </td>
                  <td class="forge-col--folded">{recorded}</td>
                  <td class="forge-col--folded">{status}</td>
                  <td>
                    {stored === null ? (
                      labels.noContext
                    ) : (
                      <a href={`${cataloguePath}/${slug}/owner`} aria-label={labels.chooseFor(name)}>
                        {labels.choose}
                      </a>
                    )}
                  </td>
                </tr>
              )
            })}
          </Table>
        ) : (
          <p class="forge-empty">{labels.empty}</p>
        )}
        {nextPage(ownersPath, nextCursor, t('next'))}
      </>,
      { lead: labels.lead, actor: context.actor },
    )
  },
)

export function registerOwnershipRecoveryPage(app: Hono<{ Bindings: Runtime }>) {
  // Any other installation keeps the page of its local members at this address.
  app.get(ownersPath, (c, next) => (c.env.config.authority.mode === 'delegated' ? recoveryPage(c) : next()))
}
