import { z } from 'zod'
import { arrivalId } from '../../core/artefact-head'
import type { RecipientRefusal } from '../../core/contextual-opening'
import { discoverGroups, discoverRecipients, type ListedGroup } from '../../core/group-query'
import { messages } from '../../i18n'
import { manageError } from '../access'
import { nextPage, sessionOperation } from './admin-browser'
import { slug } from './artefact-actions'
import { catalogueLabels } from './catalogue-labels'
import { contextualAccessLabels } from './contextual-access-labels'
import { delegatedAccessLabels } from './delegated-access-labels'
import { groupKindLabel, groupLabels } from './group-labels'
import { Badge, Fold, page, pageLink, Table } from './page'

const groupsPath = '/groups'
// `addable` and `reason` only where a document's recipients are chosen (contract version 2).
type Listed = ListedGroup & { addable?: boolean; reason?: RecipientRefusal }
const directoryQuery = z.strictObject({
  query: z.string().max(100).default(''),
  cursor: z.string().min(1).optional(),
  // The document whose access form a group is chosen for.
  artefact: slug.optional(),
  // Contract version 2: the document that slug named on the page the search started from.
  artefactId: z.uuid().optional(),
  // Or the catalogue, whose filter form comes along and returns with the chosen group.
  for: z.literal('catalogue').optional(),
  'flash-id': z.string().optional(),
})
const catalogueFields = new Set([
  'q',
  'visibility',
  'tag',
  'facet',
  'group',
  'mine',
  'favourites',
  'sort',
  'view',
])

// Delegated `/groups`: read-only discovery through the operation's one search. It reads no local group
// and decides nothing about the document it returns to, whose own page describes the choices again.
export const groupDirectory = sessionOperation(async (c, session, admin, run) => {
  const { config } = c.env
  const own = new URL(c.req.url).searchParams
  const filters = new URLSearchParams()
  if (own.has('for'))
    for (const [name, value] of [...own])
      if (catalogueFields.has(name)) {
        if (value) filters.append(name, value)
        own.delete(name)
      }
  const parsed = directoryQuery.safeParse(Object.fromEntries(own))
  if (
    !parsed.success ||
    (parsed.data.artefact && parsed.data.for) ||
    (parsed.data.artefactId && !(parsed.data.artefact && config.contractVersion !== '1'))
  )
    return manageError(config, 400, admin('malformed'), { home: '/artefacts' })
  const { query, cursor, artefact } = parsed.data
  // A contextual version searches in the context of one document, which its slug alone names on arrival.
  const about =
    artefact !== undefined && config.contractVersion !== '1'
      ? { id: parsed.data.artefactId ?? (await arrivalId(c.env.env.DB, artefact)) }
      : undefined
  return run(
    'manage.groups',
    async (context, runtime) => {
      const found =
        about && artefact
          ? await discoverRecipients(runtime.env.DB, context, artefact, about.id, query, cursor)
          : { artefactId: undefined, ...(await discoverGroups(context, query, cursor)) }
      const { artefactId, nextCursor } = found
      const groups: Listed[] = found.groups
      const t = messages(config)
      const copy = groupLabels(config)
      const labels = delegatedAccessLabels(config)
      const filterLabels = catalogueLabels(config)
      const contextual = contextualAccessLabels(config)
      const destination = artefact
        ? {
            title: labels.addTo(artefact),
            lead: about ? contextual.findLead : labels.lead,
            back: pageLink(`/artefacts/${artefact}#access`, labels.back(artefact)),
            action: labels.add,
            carried: [['artefact', artefact], ...(artefactId ? [['artefactId', artefactId]] : [])],
            href: (add: string) => `/artefacts/${artefact}?${new URLSearchParams({ add })}#access`,
          }
        : parsed.data.for && {
            title: filterLabels.chooseGroup,
            lead: filterLabels.chooseGroupLead,
            back: pageLink(`/artefacts${filters.size ? `?${filters}` : ''}`, filterLabels.back),
            action: filterLabels.filter,
            carried: [['for', parsed.data.for], ...filters],
            href: (group: string) => {
              const chosen = new URLSearchParams(filters)
              chosen.set('group', group)
              return `/artefacts?${chosen}`
            },
          }
      const params = new URLSearchParams(destination?.carried)
      if (query) params.set('query', query)
      return page(
        c,
        session,
        destination?.title ?? t.groups.title,
        <>
          <form method="get" action={groupsPath} class="forge-toolbar forge-form" aria-label={labels.search}>
            {destination?.carried.map(([name, value]) => (
              <input type="hidden" name={name} value={value} />
            ))}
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
                ...(destination ? [labels.action] : []),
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
                    {destination && (
                      <td>
                        {group.reason && <span>{contextual.unavailable[group.reason]}</span>}
                        {group.addable && artefactId && (
                          <form method="post" action={`/artefacts/${artefact}/access`}>
                            <input type="hidden" name="artefactId" value={artefactId} />
                            <input type="hidden" name="add" value={JSON.stringify(group.reference)} />
                            <button
                              class="forge-button"
                              type="submit"
                              name="action"
                              value="review-groups"
                              aria-label={`${destination.action} ${group.label}`}
                            >
                              {destination.action}
                            </button>
                          </form>
                        )}
                        {!about && group.active && (
                          <a
                            class="forge-button"
                            href={destination.href(group.reference)}
                            aria-label={`${destination.action} ${group.label}`}
                          >
                            {destination.action}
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
          lead: destination?.lead ?? labels.lead,
          actor: context.actor,
          beforeTitle: destination?.back,
        },
      )
    },
    'internal',
    about,
  )
})
