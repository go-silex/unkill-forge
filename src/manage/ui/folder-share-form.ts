import { z } from 'zod'
import { artefactTagMaxLength } from '../../core/artefact-tags'
import type { FolderClient } from '../../core/group-share'
import {
  type ChosenDocument,
  maxSharedDocuments,
  type ReviewedDocument,
} from '../../core/group-share-recipient'
import { hashSecret } from '../../core/index'
import { id, slug } from './artefact-actions'

// A document as one field: its ID and slug, then for a confirmation the version and the grants reviewed. No
// part contains the separator.
const separator = '/'
const parts = (text: string) => text.split(separator)
const chosen = z
  .string()
  .max(200)
  .transform(parts)
  .pipe(z.tuple([id, slug]))
  .transform(([id, slug]) => ({ id, slug }))
// Fifty grants, each with an ID, a slug and a role, in hexadecimal.
const maxGrants = 20_000
const reviewed = z
  .string()
  .max(maxGrants + 300)
  .transform(parts)
  .pipe(z.tuple([id, slug, z.string().regex(/^\d{1,15}$/), z.string().regex(/^[\w-]*$/)]))
  .transform(([id, slug, updatedAt, grants]) => ({ id, slug, updatedAt: Number(updatedAt), grants }))
export const reviewedField = ({ id, slug, updatedAt, grants }: ReviewedDocument) =>
  [id, slug, updatedAt, grants].join(separator)

export const chosenField = ({ id, slug }: ChosenDocument) => [id, slug].join(separator)

// The group a page was shown for, without its reference: in delegated mode, the member may not be allowed to
// discover the group.
export const clientMark = ({ tag, group }: FolderClient) => hashSecret(JSON.stringify([tag, group]))

const facet = z.string().max(artefactTagMaxLength)
const seen = { facet, client: z.string().max(64) }
export const step = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('review'),
    ...seen,
    cursor: z.string().max(2000).optional(),
    documents: z.array(chosen).default([]),
  }),
  z.strictObject({
    action: z.literal('share'),
    ...seen,
    // Those the review could not offer come without a version, only to have their answer in the result.
    documents: z
      .array(z.union([reviewed, chosen]))
      .min(1)
      .max(maxSharedDocuments),
  }),
])
export const formLimit = maxSharedDocuments * (maxGrants + 400) + 4096
