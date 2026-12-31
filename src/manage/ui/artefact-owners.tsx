import type { Config } from '../../config'
import type { EligibleOwner, InactiveOwnerArtefact } from '../../core/artefacts'
import { time } from '../../dates'
import { type AdminTranslate, messages } from '../../i18n'
import { artefactLabels } from './artefact-labels'
import { roomPanelPath } from './document-place'
import { Action, Badge, Table } from './page'

export const ownersPath = '/admin/owners'
const maxOwnerQuery = 120

export function ownerQuery(query: string | undefined) {
  return (query ?? '').trim().slice(0, maxOwnerQuery).toWellFormed()
}

export function OwnerTransfer({
  config,
  t,
  artefact,
  owners,
  query,
  params,
  path,
  action = path,
  listed = false,
}: {
  config: Config
  t: AdminTranslate
  artefact: Pick<InactiveOwnerArtefact, 'id' | 'slug' | 'owner'>
  owners: readonly EligibleOwner[]
  query: string
  params: URLSearchParams
  path: string
  // Where the transfer posts, when it is not the page itself.
  action?: string
  listed?: boolean
}) {
  const labels = artefactLabels(config)
  return (
    <>
      <form class="forge-action" method="get" action={listed ? ownersPath : path}>
        {Array.from(params, ([name, value]) => (
          <input type="hidden" name={name} value={value} />
        ))}
        <label>
          {labels.searchOwners}{' '}
          <input type="search" name="ownerQuery" value={query} maxlength={maxOwnerQuery} />
        </label>
        <button class="forge-button" type="submit">
          {t('search')}
        </button>
      </form>
      {owners.length ? (
        <Action
          action="transfer"
          label={labels.transfer}
          variant="primary"
          path={action}
          fields={{
            artefactId: artefact.id,
            expectedOwnerId: artefact.owner.id,
            ...(listed ? { slug: artefact.slug } : {}),
          }}
          sheet={{
            title: labels.transfer,
            body: labels.transferBody,
            label: labels.transfer,
            cancel: messages(config).confirmation.cancel,
          }}
        >
          <label>
            {labels.newOwner}{' '}
            <select name="newOwnerId" required>
              <option value="" selected disabled>
                {labels.pickOwner}
              </option>
              {owners.map(({ id, name }) => (
                <option value={id}>{name}</option>
              ))}
            </select>
          </label>
        </Action>
      ) : (
        <p class="forge-empty">{labels.noOwners}</p>
      )}
    </>
  )
}

export function InactiveOwners({
  config,
  t,
  artefacts,
  selected,
  owners,
  query,
  cursor,
}: {
  config: Config
  t: AdminTranslate
  artefacts: readonly InactiveOwnerArtefact[]
  selected: string | undefined
  owners: readonly EligibleOwner[]
  query: string
  cursor: string | undefined
}) {
  const labels = artefactLabels(config)
  const base = new URLSearchParams()
  if (cursor) base.set('cursor', cursor)
  const path = base.size ? `${ownersPath}?${base}` : ownersPath
  return (
    <>
      <p>{labels.inactiveOwnersHelp}</p>
      {artefacts.length ? (
        <Table columns={[t('title'), labels.owner, t('updated'), t('actions')]}>
          {artefacts.map((artefact) => {
            const params = new URLSearchParams(base)
            params.set('ownerFor', artefact.slug)
            return (
              <tr>
                <td>
                  <a href={roomPanelPath(artefact.slug, 'details')}>
                    {artefact.title.trim() || artefact.slug}
                  </a>
                </td>
                <td>
                  {artefact.owner.name} <Badge variant="warn">{labels.inactive}</Badge>
                </td>
                <td>{time(config, artefact.updatedAt)}</td>
                <td>
                  {selected === artefact.slug ? (
                    <OwnerTransfer {...{ config, t, artefact, owners, query, params, path }} listed />
                  ) : (
                    <a href={`${ownersPath}?${params}`}>{labels.transfer}</a>
                  )}
                </td>
              </tr>
            )
          })}
        </Table>
      ) : (
        <p class="forge-empty">{t('noResults')}</p>
      )}
    </>
  )
}
