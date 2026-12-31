import type { Hono } from 'hono'
import type { Runtime } from '../../config'
import { type Actor, isDelegated } from '../../core/actor-projection'
import { countHumanMembers } from '../../core/admin'
import { listInactiveOwners, listRestrictedArtefacts } from '../../core/artefacts'
import { adminCountLimit } from '../../core/pagination'
import { time } from '../../dates'
import { messages } from '../../i18n'
import { browser, nextPage, operationBrowser } from './admin-browser'
import { administrationLabels } from './administration-labels'
import { artefactLabels } from './artefact-labels'
import { ownersPath } from './artefact-owners'
import { roomPanelPath } from './document-place'
import { administrationPath, managementPlaces, restrictedPath } from './management-places'
import { membersPath } from './member-actions'
import { Badge, page, Table } from './page'

// What waits for an administrator, by the address of its page. Delegated, the application decides about
// people and owners, and only their own page asks it.
async function attention(runtime: Runtime, actor: Actor): Promise<Record<string, string | false>> {
  if (isDelegated(actor)) return {}
  const { config, env } = runtime
  const labels = administrationLabels(config)
  const [{ pending }, owners, restricted] = await Promise.all([
    countHumanMembers(env.DB, actor.id),
    listInactiveOwners(runtime, actor),
    config.requireInternalAccess ? listRestrictedArtefacts(runtime, actor) : undefined,
  ])
  const documents = (list: typeof owners | undefined) =>
    !!list?.artefacts.length &&
    labels.documents(list.nextCursor ? `${list.artefacts.length}+` : `${list.artefacts.length}`)
  return {
    [membersPath]:
      pending > 0 && labels.requests(pending > adminCountLimit ? `${adminCountLimit}+` : `${pending}`),
    [ownersPath]: documents(owners),
    [restrictedPath]: documents(restricted),
  }
}

const administrationPage = operationBrowser(
  'manage.administration',
  'admin',
  async (c, session, { actor }, _, runtime) => {
    const { config } = c.env
    const { affiliation } = isDelegated(actor) ? actor.delegated : actor
    const waiting = await attention(runtime, actor)
    return page(
      c,
      session,
      messages(config).tray.admin,
      <>
        {/* biome-ignore lint/a11y/noRedundantRoles: Safari removes unstyled lists from the accessibility tree. */}
        <ul class="forge-places" role="list">
          {managementPlaces(config, { role: 'admin', affiliation }, false).map(({ href, label, about }) => (
            <li>
              <a href={href}>{label}</a>
              {waiting[href] && <Badge variant="warn">{waiting[href]}</Badge>}
              <p class="forge-admin-meta">{about}</p>
            </li>
          ))}
        </ul>
      </>,
      { actor, lead: administrationLabels(config).lead },
    )
  },
)

// The documents the instance no longer lets anyone create, for the administrators to review.
const restrictedPage = browser('admin', async (c, session, actor, t) => {
  const { config } = c.env
  const labels = administrationLabels(config)
  const { artefacts, nextCursor } = await listRestrictedArtefacts(c.env, actor, c.req.query('cursor'))
  return page(
    c,
    session,
    labels.restricted,
    <>
      {artefacts.length ? (
        <Table columns={[t('title'), artefactLabels(config).owner, t('updated')]}>
          {artefacts.map(({ slug, title, owner, updatedAt }) => (
            <tr>
              <td>
                <a href={roomPanelPath(slug, 'share')}>{title.trim() || slug}</a>
              </td>
              <td dir="auto">{owner.name}</td>
              <td>{time(config, updatedAt)}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <p class="forge-empty">{labels.noRestricted}</p>
      )}
      {nextPage(restrictedPath, nextCursor, t('next'))}
    </>,
    { lead: labels.restrictedLead },
  )
})

export function registerAdministrationPages(app: Hono<{ Bindings: Runtime }>) {
  app.get(administrationPath, administrationPage)
  app.get(restrictedPath, (c, next) => (c.env.config.requireInternalAccess ? restrictedPage(c) : next()))
}
