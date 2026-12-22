import type { Config } from '../config'
import type { Actor } from './actor-projection'
import { ArtefactError } from './artefact-error'
import { guardedActor } from './artefact-head'
import { hashSecret } from './index'

const maxTargetLength = 4096

// `slug` is the one the submitted share URL names, current or previous.
type Target =
  | { url: string; shareLinkId: null; artefactId: null; slug: null }
  | { url: null; shareLinkId: string; artefactId: string; slug: string }

// The document `a` serves its share links under the slug bound at `parameter`. A renamed artefact keeps
// serving them under the old slug through a root redirect.
function servesShares(parameter: string) {
  return '(a.slug = ?N OR (NOT EXISTS (SELECT 1 FROM artefacts WHERE slug = ?N) AND EXISTS (SELECT 1 FROM redirects r WHERE r.from_prefix = '
    .concat("'/s/' || ?N || '/' AND r.target_artefact_id = a.id AND r.target_path = '')))")
    .replaceAll('?N', parameter)
}

// Short-link writes bind the new share ID at ?4 and the slug of its submitted URL at `slugParameter`;
// `rank` is the operation's actor on the alias `a`.
export function manageableNewTarget({ rank }: { rank: string }, slugParameter: string) {
  return [
    '(?4 IS NULL OR EXISTS (SELECT 1 FROM share_links s JOIN artefacts a ON a.id = s.artefact_id',
    'WHERE s.id = ?4 AND s.revoked_at IS NULL AND a.deleted_at IS NULL AND',
    servesShares(slugParameter),
    'AND',
    rank,
    '>= 3))',
  ].join(' ')
}

// A share URL of this instance becomes a share link reference; any other http(s) URL stays external.
export async function resolveTarget(
  db: D1Database,
  config: Config,
  actor: Actor,
  input: string,
): Promise<Target> {
  const url = input.length <= maxTargetLength ? URL.parse(input) : null
  if (
    !url ||
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username ||
    url.password ||
    url.href.length > maxTargetLength
  )
    throw new ArtefactError(
      'invalid_input',
      'The target must be an http or https URL of at most 4,096 characters, without credentials',
    )
  if (url.origin === config.shortOrigin)
    throw new ArtefactError('invalid_input', 'The target cannot be a short URL')
  // Cloudflare serves the read host over http too, accepts a trailing-dot host name, decodes unreserved
  // percent-escapes and merges repeated slashes before routing; match share URLs as the read host receives them.
  const read = new URL(config.readOrigin)
  const host = (name: string) => name.replace(/\.$/, '')
  const readHost = host(url.hostname) === host(read.hostname) && url.port === read.port
  const path = url.pathname
    .replace(/%[0-9A-Fa-f]{2}/g, (encoded) => {
      const character = String.fromCharCode(Number.parseInt(encoded.slice(1), 16))
      return /[A-Za-z0-9._~-]/.test(character) ? character : encoded
    })
    .replace(/\/{2,}/g, '/')
  if (!readHost || !path.startsWith('/s/'))
    return { url: url.href, shareLinkId: null, artefactId: null, slug: null }
  const share = /^\/s\/([^/]+)\/([^/]+)\/?$/.exec(path)
  if (!share || url.search || url.hash)
    throw new ArtefactError('invalid_input', 'A share target is a share URL without path, query or fragment')
  const guarded = guardedActor(actor, 'a', 3)
  const link = await db
    .prepare(
      [
        'SELECT s.id, s.artefact_id AS artefactId,',
        guarded.rank,
        `AS rank FROM share_links s JOIN artefacts a ON a.id = s.artefact_id
      WHERE s.key_hash = ?1 AND s.revoked_at IS NULL AND a.deleted_at IS NULL AND`,
        servesShares('?2'),
      ].join(' '),
    )
    .bind(await hashSecret(share[2]), share[1], ...guarded.values)
    .first<{ id: string; artefactId: string; rank: number }>()
  if (!link) throw new ArtefactError('not_found', 'No active share link of a live artefact has this URL')
  if (link.rank < 3) throw new ArtefactError('forbidden', 'Manager access to the target artefact is required')
  return { url: null, shareLinkId: link.id, artefactId: link.artefactId, slug: share[1] }
}
