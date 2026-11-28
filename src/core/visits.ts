// Visit records hold only these derived fields: never the IP address, the user agent, the path or the query.
export type Visit = { country: string | null; referrerHost: string | null; bot: boolean; browser: string }

const dayMs = 24 * 60 * 60 * 1_000
export const maxStatsDays = 365
const breakdownLimit = 50

// In-app browsers name their app (LinkedInApp, Slack, Discord): only the fetchers below count as bots.
const botAgent =
  /bot\b|bot\/|crawl|spider|slurp|preview|imgproxy|scrape|monitor|uptime|headless|lighthouse|facebookexternalhit|embedly|whatsapp|curl\/|wget\/|python|go-http-client|java\/|okhttp|axios|node-fetch|undici|libwww|httpclient|postman|php\//i

const browsers: [string, RegExp][] = [
  ['edge', /\bEdg(?:e|A|iOS)?\//],
  ['opera', /\bOPR\/|\bOpera\b/],
  ['samsung', /\bSamsungBrowser\//],
  ['firefox', /\bFirefox\/|\bFxiOS\//],
  ['chrome', /\bChrome\/|\bCriOS\/|\bChromium\//],
  ['safari', /\bSafari\//],
]

function country(request: Request) {
  const value = (request as Request & { cf?: { country?: unknown } }).cf?.country
  return typeof value === 'string' && (/^[A-Z]{2}$/.test(value) || value === 'T1') && value !== 'XX'
    ? value
    : null
}

function referrerHost(request: Request) {
  const referrer = URL.parse(request.headers.get('Referer') ?? '')
  if (!referrer || (referrer.protocol !== 'https:' && referrer.protocol !== 'http:')) return null
  return referrer.hostname && referrer.hostname.length <= 253 ? referrer.hostname : null
}

export function classifyVisit(request: Request): Visit {
  const agent = request.headers.get('User-Agent') ?? ''
  return {
    country: country(request),
    referrerHost: referrerHost(request),
    bot: agent.trim() === '' || botAgent.test(agent),
    browser: browsers.find(([, pattern]) => pattern.test(agent))?.[0] ?? 'other',
  }
}

type Count = { visits: number; nonBotVisits: number }
type Source =
  | { table: 'short_link_visits'; key: 'short_link_id' }
  | { table: 'share_link_visits'; key: 'share_link_id' }
export const shortLinkVisits: Source = { table: 'short_link_visits', key: 'short_link_id' }
export const shareLinkVisits: Source = { table: 'share_link_visits', key: 'share_link_id' }

// The table and key come from the fixed sources above, never from input. `head` reads the counted row in the
// same batch, so its totals and the window come from one snapshot.
export async function visitStats<Head>(
  db: D1Database,
  { table, key }: Source,
  id: string,
  days: number,
  now: number,
  head: D1PreparedStatement,
) {
  const since = Math.floor(now / dayMs) * dayMs - (days - 1) * dayMs
  const [first, byDay, byCountry, byReferrer] = await db.batch<Count & Record<string, string | null>>([
    head,
    db
      .prepare(`SELECT date(at / 1000, 'unixepoch') AS day, COUNT(*) AS visits, SUM(1 - bot) AS nonBotVisits
        FROM ${table} WHERE ${key} = ?1 AND at >= ?2 GROUP BY day ORDER BY day`)
      .bind(id, since),
    ...[
      ['country', 'country'],
      ['referrer_host', 'host'],
    ].map(([column, alias]) =>
      db
        .prepare(`SELECT ${column} AS ${alias}, COUNT(*) AS visits, SUM(1 - bot) AS nonBotVisits FROM ${table}
          WHERE ${key} = ?1 AND at >= ?2 GROUP BY ${alias} ORDER BY visits DESC, ${alias} IS NULL, ${alias}
          LIMIT ${breakdownLimit}`)
        .bind(id, since),
    ),
  ])
  const stats = {
    days,
    since: new Date(since).toISOString().slice(0, 10),
    visits: byDay.results.reduce((sum, row) => sum + row.visits, 0),
    nonBotVisits: byDay.results.reduce((sum, row) => sum + row.nonBotVisits, 0),
    byDay: byDay.results,
    byCountry: byCountry.results,
    byReferrer: byReferrer.results,
  }
  return { head: first.results[0] as Head | undefined, stats }
}
