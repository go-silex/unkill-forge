import { z } from 'zod'
import { ArtefactError } from '../../core/artefact-error'
import { arrivalId } from '../../core/artefact-head'
import { discoverRecipients } from '../../core/group-query'
import { messages } from '../../i18n'
import { manageError } from '../access'
import { nextPage, sessionOperation } from './admin-browser'
import { slug } from './artefact-actions'
import { delegatedAccessLabels } from './delegated-access-labels'
import { documentPlace, roomPanelPath } from './document-place'
import { groupKindLabel, groupLabels } from './group-labels'
import { Badge, Fold, page, pageLink, Table } from './page'

const groupsPath = '/groups'
const directoryQuery = z.strictObject({
  query: z.string().max(100).default(''),
  cursor: z.string().min(1).optional(),
  // The document a group is chosen for.
  artefact: slug.optional(),
  // The document that slug named on the page the search started from.
  artefactId: z.uuid().optional(),
  // Opened from the Share panel, where the change then continues.
  panel: z.literal('share').optional(),
  'flash-id': z.string().optional(),
})

// Delegated `/groups`: read-only discovery through the operation's one search, in the context of one
// document, which its slug alone names on arrival. It reads no local group and decides nothing about that
// document, whose own page describes the choice again.
export const groupDirectory = sessionOperation(async (c, session, admin, run) => {
  const { config } = c.env
  const parsed = directoryQuery.safeParse(Object.fromEntries(new URL(c.req.url).searchParams))
  if (!parsed.success || (parsed.data.artefactId && !parsed.data.artefact))
    return manageError(config, 400, admin('malformed'), { home: '/artefacts' })
  const { query, cursor, artefact, panel } = parsed.data
  const about =
    artefact === undefined
      ? undefined
      : { id: parsed.data.artefactId ?? (await arrivalId(c.env.env.DB, artefact)) }
  return run(
    'manage.groups',
    async (context, runtime) => {
      if (!about || artefact === undefined)
        throw new ArtefactError('forbidden', 'Group search needs a context')
      const { artefactId, groups, nextCursor } = await discoverRecipients(
        runtime.env.DB,
        context,
        artefact,
        about.id,
        query,
        cursor,
      )
      const t = messages(config)
      const copy = groupLabels(config)
      const labels = delegatedAccessLabels(config)
      const carried = [
        ['artefact', artefact],
        ['artefactId', artefactId],
        ...(panel ? [['panel', panel]] : []),
      ]
      const place = documentPlace(artefact, panel ?? null)
      const params = new URLSearchParams(carried)
      if (query) params.set('query', query)
      return page(
        c,
        session,
        labels.addTo(artefact),
        <>
          <form method="get" action={groupsPath} class="forge-toolbar forge-form" aria-label={labels.search}>
            {carried.map(([name, value]) => (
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
              columns={[t.groups.name, { folded: t.membership.affiliation }, copy.status, labels.action]}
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
                    <td>
                      {group.reason && <span>{labels.unavailable[group.reason]}</span>}
                      {group.addable && (
                        <form method="post" action={place.access}>
                          <input type="hidden" name="artefactId" value={artefactId} />
                          <input type="hidden" name="add" value={JSON.stringify(group.reference)} />
                          <button
                            class="forge-button"
                            type="submit"
                            name="action"
                            value="review-groups"
                            aria-label={`${labels.add} ${group.label}`}
                          >
                            {labels.add}
                          </button>
                        </form>
                      )}
                    </td>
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
          lead: labels.findLead,
          actor: context.actor,
          beforeTitle: pageLink(panel ? roomPanelPath(artefact, panel) : place.view, labels.back(artefact)),
        },
      )
    },
    'internal',
    about,
  )
})
