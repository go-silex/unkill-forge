export const groupKindPattern = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$(?![\s\S])/
export const groupStatusValues = ['active', 'archived'] as const
export type GroupStatus = (typeof groupStatusValues)[number]
export const externalGroupTypePattern = /^[a-z0-9][a-z0-9_-]{0,31}$(?![\s\S])/

export const bindingJsonSql = `CASE WHEN b.group_id IS NOT NULL THEN json_object(
  'source', b.source_id, 'externalType', b.external_type, 'externalId', b.external_id
) END`
