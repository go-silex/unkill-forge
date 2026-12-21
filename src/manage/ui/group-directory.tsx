import { z } from 'zod'
import { discoverGroups } from '../../core/group-query'
import { messages } from '../../i18n'
import { manageError } from '../access'
import { nextPage, sessionOperation } from './admin-browser'
import { slug } from './artefact-actions'
import { delegatedAccessLabels } from './delegated-access-labels'
import { groupKindLabel, groupLabels } from './group-labels'
import { Badge, Fold, page, pageLink, Table } from './page'

const groupsPath = '/groups'
const directoryQuery = z.strictObject({
  query: z.string().max(100).default(''),
  cursor: z.string().min(1).optional(),
  // The document whose access form a group is chosen for.
  artefact: slug.optional(),
  'flash-id': z.string().optional(),
})

// Delegated `/groups`: read-only discovery through the operation's one search. It reads no local group
// and decides nothing about the document it returns to, whose own page describes the choices again.
export const groupDirectory = sessionOperation(async (c, session, admin, run) => {
  const { config } = c.env
  const parsed = directoryQuery.safeParse(Object.fromEntries(new URL(c.req.url).searchParams))
  if (!parsed.success) return manageError(config, 400, admin('malformed'), { home: '/artefacts' })
  const { query, cursor, artefact } = parsed.data
  return run(
    'manage.groups',
    async (context) => {
      const { groups, nextCursor } = await discoverGroups(context, query, cursor)
      const t = messages(config)
      const copy = groupLabels(config)
      const labels = delegatedAccessLabels(config)
      const detail = `/artefacts/${artefact}`
      const params = new URLSearchParams()
      if (query) params.set('query', query)
      if (artefact) params.set('artefact', artefact)
      return page(
        c,
        session,
        artefact ? labels.addTo(artefact) : t.groups.title,
        <>
          <form method="get" action={groupsPath} class="forge-toolbar forge-form" aria-label={labels.search}>
            {artefact && <input type="hidden" name="artefact" value={artefact} />}
            <label>
              {labels.search}
              <input type="search" name="query" value={query} maxlength={100} />
            </label>
            <button type="submit">{labels.submit}</button>
          </form>
          {groups.length ? (
            <Table
              columns={[
                t.groups.name,
                { folded: t.membership.affiliation },
                copy.status,
                ...(artefact ? [labels.action] : []),
              ]}
            >
              {groups.map((group) => {
                const affiliation = t.affiliations[group.affiliation]
                return (
                  <tr>
                    <td>
                      <strong dir="auto">{group.label}</strong>
                      <div class="forge-member-identity">
                        <Badge variant="muted">{groupKindLabel(config, group.kind)}</Badge>{' '}
                        <code>{group.reference}</code>
                      </div>
                      <Fold label={t.membership.affiliation}>{affiliation}</Fold>
                    </td>
                    <td class="forge-col--folded">{affiliation}</td>
                    <td>
                      <Badge variant={group.active ? 'ok' : 'warn'}>
                        {group.active ? copy.active : copy.archived}
                      </Badge>
                    </td>
                    {artefact && (
                      <td>
                        {group.active && (
                          <a
                            class="forge-button"
                            href={`${detail}?${new URLSearchParams({ add: group.reference })}#access`}
                            aria-label={`${labels.add} ${group.label}`}
                          >
                            {labels.add}
                          </a>
                        )}
                      </td>
                    )}
                  </tr>
                )
              })}
            </Table>
          ) : (
            <p class="forge-empty">{labels.empty}</p>
          )}
          {nextPage(groupsPath, nextCursor, admin('next'), params)}
        </>,
        {
          lead: labels.lead,
          actor: context.actor,
          beforeTitle: artefact && pageLink(`${detail}#access`, labels.back(artefact)),
        },
      )
    },
    'internal',
  )
})
