import { base64url } from 'jose'
import { type DirectoryGroupKey, validDirectoryKey } from '../../core/directory-groups'
import { validDirectoryString } from '../../core/directory-keys'
import {
  readDirectoryGroupMembers,
  readDirectoryGroups,
  readDirectoryMembers,
} from '../../core/directory-read'
import { trimLookahead } from '../../core/pagination'
import { directoryError, directoryJson } from './responses'

type Endpoint = DirectoryGroupKey | 'members' | 'groups'
type Cursor = { v: 1; scope: string[]; after: string[] }

function encode(cursor: Cursor): string {
  return base64url.encode(JSON.stringify(cursor))
}

function decode(value: string, scope: string[], count: number): string[] | null {
  if (!value || value.length > 4608 || !/^[A-Za-z0-9_-]+$/.test(value)) return null
  try {
    const parsed: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(base64url.decode(value)),
    )
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const item = parsed as Record<string, unknown>
    if (
      Object.keys(item).sort().join(',') !== 'after,scope,v' ||
      item.v !== 1 ||
      !Array.isArray(item.scope) ||
      item.scope.length !== scope.length ||
      !item.scope.every((part, index) => part === scope[index]) ||
      !Array.isArray(item.after) ||
      item.after.length !== count ||
      !item.after.every((part) => typeof part === 'string')
    )
      return null
    const cursor = item as Cursor
    if (encode(cursor) !== value) return null
    return cursor.after
  } catch {
    return null
  }
}

const invalid = () => directoryError(400, 'invalid_input', 'Invalid query parameters')

export async function directoryRead(
  db: D1Database,
  source: string,
  search: URLSearchParams,
  key: Endpoint,
): Promise<Response> {
  const groupMembers = typeof key !== 'string'
  if (groupMembers && (key.source !== source || !validDirectoryKey(key))) return invalid()
  const allowed = groupMembers
    ? ['cursor', 'limit']
    : key === 'groups'
      ? ['cursor', 'limit', 'status', 'externalType']
      : ['cursor', 'limit', 'status']
  for (const name of search.keys()) {
    if (!allowed.includes(name) || search.getAll(name).length !== 1) return invalid()
  }
  const limitText = search.get('limit')
  const limit = limitText === null ? (groupMembers ? 200 : 100) : Number(limitText)
  if (
    (limitText !== null && !/^[1-9][0-9]*$/.test(limitText)) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > (groupMembers ? 500 : 200)
  )
    return invalid()
  const status = search.get('status') ?? 'all'
  if (
    !groupMembers &&
    !(key === 'members' ? ['all', 'active', 'removed'] : ['all', 'active', 'archived']).includes(status)
  )
    return invalid()
  const externalType = search.get('externalType')
  if (externalType !== null && !validDirectoryKey({ source, externalType, externalId: 'x' })) return invalid()
  const scope = groupMembers
    ? ['group-members', source, key.externalType, key.externalId]
    : key === 'members'
      ? ['members', source, status]
      : ['groups', source, status, externalType ?? '']
  const cursorText = search.get('cursor')
  const after = cursorText === null ? null : decode(cursorText, scope, key === 'groups' ? 2 : 1)
  if (cursorText !== null && after === null) return invalid()
  if (
    after &&
    (key === 'groups'
      ? !validDirectoryKey({ source, externalType: after[0], externalId: 'x' }) ||
        !validDirectoryString(after[1], 256)
      : !validDirectoryString(after[0], 255))
  )
    return invalid()

  if (key === 'members') {
    const rows = await readDirectoryMembers(db, source, status, after?.[0] ?? null, limit)
    const last = trimLookahead(rows, limit)
    return directoryJson({
      members: rows,
      nextCursor: last ? encode({ v: 1, scope, after: [last.subject] }) : null,
    })
  }
  if (key === 'groups') {
    const rows = await readDirectoryGroups(
      db,
      source,
      status,
      externalType,
      after ? [after[0], after[1]] : null,
      limit,
    )
    const last = trimLookahead(rows, limit)
    return directoryJson({
      groups: rows.map(
        ({ source: bindingSource, externalType: type, externalId, lastSyncedAt, ...group }) => ({
          ...group,
          binding: { source: bindingSource, externalType: type, externalId, lastSyncedAt },
        }),
      ),
      nextCursor: last ? encode({ v: 1, scope, after: [last.externalType, last.externalId] }) : null,
    })
  }
  const result = await readDirectoryGroupMembers(db, key, after?.[0] ?? null, limit)
  if (!result.found) return directoryError(404, 'not_found', 'Group not found')
  const last = trimLookahead(result.subjects, limit)
  return directoryJson({
    subjects: result.subjects,
    nextCursor: last ? encode({ v: 1, scope, after: [last] }) : null,
  })
}
