import { z } from 'zod'
import type { enShort } from '../../i18n-short'
import { Table } from './page'

const windows = ['7', '30', '90'] as const
export const visitWindow = z.enum(windows).default('30').transform(Number)

type Counts = { visits: number; nonBotVisits: number }
type Bucket = Counts & Record<string, string | null>
type Breakdown = Counts & { byDay: Bucket[]; byCountry: Bucket[]; byReferrer: Bucket[] }
type Labels = Pick<
  typeof enShort.manage,
  | 'visits'
  | 'nonBotVisits'
  | 'visitStats'
  | 'lifetime'
  | 'period'
  | 'days'
  | 'show'
  | 'noVisits'
  | 'byDay'
  | 'byCountry'
  | 'byReferrer'
  | 'unknown'
  | 'noReferrer'
>

export function CountCells({ visits, nonBotVisits }: Counts) {
  return (
    <>
      <td>{visits}</td>
      <td>{nonBotVisits}</td>
    </>
  )
}

function VisitBreakdown({ stats, labels }: { stats: Breakdown; labels: Labels }) {
  if (stats.visits === 0) return <p class="forge-empty">{labels.noVisits}</p>
  const groups = [
    [labels.byDay, 'day', stats.byDay, labels.unknown],
    [labels.byCountry, 'country', stats.byCountry, labels.unknown],
    [labels.byReferrer, 'host', stats.byReferrer, labels.noReferrer],
  ] as const
  return (
    <>
      {groups.map(([title, field, rows, missing]) => (
        <section aria-label={title}>
          <h3>{title}</h3>
          <Table columns={[title, labels.visits, labels.nonBotVisits]}>
            {rows.map((row) => (
              <tr>
                <th scope="row">{row[field] ?? missing}</th>
                <CountCells visits={row.visits} nonBotVisits={row.nonBotVisits} />
              </tr>
            ))}
          </Table>
        </section>
      ))}
    </>
  )
}

export function VisitStats({
  link,
  labels,
  path,
}: {
  link: Counts & { stats: Breakdown & { days: number } }
  labels: Labels
  path: string
}) {
  const { stats } = link
  return (
    <section aria-label={labels.visitStats}>
      <h2>{labels.visitStats}</h2>
      <Table columns={[labels.period, labels.visits, labels.nonBotVisits]}>
        <tr>
          <th scope="row">{labels.lifetime}</th>
          <CountCells visits={link.visits} nonBotVisits={link.nonBotVisits} />
        </tr>
        <tr>
          <th scope="row">{labels.days(stats.days)}</th>
          <CountCells visits={stats.visits} nonBotVisits={stats.nonBotVisits} />
        </tr>
      </Table>
      <div class="forge-toolbar">
        <form class="forge-action" method="get" action={path}>
          <label>
            {labels.period}{' '}
            <select name="days">
              {windows.map((value) => (
                <option value={value} selected={Number(value) === stats.days}>
                  {labels.days(Number(value))}
                </option>
              ))}
            </select>
          </label>
          <button class="forge-button" type="submit">
            {labels.show}
          </button>
        </form>
      </div>
      <VisitBreakdown stats={stats} labels={labels} />
    </section>
  )
}
