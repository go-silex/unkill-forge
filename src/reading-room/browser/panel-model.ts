import type { QuoteOrigin } from '../quote-text'
import type { AnchorResult } from './panel-wire'

export type Viewer = { id: string; affiliation: string; access: string }
export type Target = { path?: string; slide?: unknown; element?: unknown; quote?: { exact: string } } | null
export type Comment = {
  id: string
  deleted?: true
  author: { id: string; name: string; kind: string }
  body: string
  createdAt: number
  editedAt: number | null
}
export type Thread = Comment & {
  status: 'open' | 'resolved'
  target: Target
  revision: number
  scope: string
  resolvedBy?: { name: string } | null
  replies: Comment[]
}
// What the server said about a quote when the artefact's head was revision `head`.
export type KnownOrigin = { head: number; origin: QuoteOrigin | undefined }
export type Page = {
  threads: Thread[]
  missingPaths: string[]
  revision: number
  origins: Record<string, QuoteOrigin>
  nextCursor?: string
  viewer: Viewer | null
}
export type Place =
  | { kind: 'artefact' | 'orphaned' | 'pending' | 'passage' }
  | { kind: 'elsewhere'; path: string }
  | { kind: 'slide'; index: number }
export type Current = { index: number; key?: string }
export type SlideTarget = { type: 'slide'; index: number; path: string; key?: string }

// How the guest must treat the target on the shown revision; undefined on the one it was posted on.
export const originOn = (shown: number, thread: { revision: number }, known: KnownOrigin | undefined) => {
  if (thread.revision >= shown) return undefined
  // 'same' compares with the head, which another member may have moved past the shown revision.
  if (!known?.origin || (known.origin === 'same' && known.head !== shown)) return 'unknown'
  return known.origin
}
// An answer for the shown revision outlives a newer head.
export const keepOrigins = (
  into: Map<string, KnownOrigin>,
  page: Page,
  last: Map<string, KnownOrigin>,
  shown: number | undefined,
) => {
  for (const { id } of page.threads) {
    const known = last.get(id)
    into.set(id, known && known.head === shown ? known : { head: page.revision, origin: page.origins[id] })
  }
}

const accessRank: Record<string, number> = { reader: 1, editor: 2, manager: 3 }
export const may = (
  viewer: Viewer | null,
  action: string,
  comment: { deleted?: true; author?: { id: string } },
): boolean => {
  if (!viewer || comment.deleted) return false
  const own = comment.author!.id === viewer.id
  if (action === 'edit') return own
  if (action === 'status') return own || accessRank[viewer.access] >= 2
  if (action === 'delete') return own || accessRank[viewer.access] >= 3
  return false
}
export const replyId = (thread: { id: string; deleted?: true; replies: { id: string }[] }): string | null => {
  if (!thread.deleted) return thread.id
  const last = thread.replies[thread.replies.length - 1]
  return last ? last.id : null
}
export const wholeArtefact = (target: Target): boolean =>
  !target ||
  (target.path === undefined &&
    target.slide === undefined &&
    target.element === undefined &&
    target.quote === undefined)
export const placementOf = (
  thread: { target: Target },
  result: AnchorResult | undefined,
  missing: Set<string>,
): Place => {
  const target = thread.target
  if (wholeArtefact(target)) return { kind: 'artefact' }
  if (typeof target?.path === 'string' && missing.has(target.path)) return { kind: 'orphaned' }
  if (!result) return { kind: 'pending' }
  if (result.state === 'orphaned') return { kind: 'orphaned' }
  if (result.state === 'elsewhere') return { kind: 'elsewhere', path: target?.path || '' }
  return result.index ? { kind: 'slide', index: result.index } : { kind: 'passage' }
}
export const arrange = <T extends { id: string; status: 'open' | 'resolved' }>(
  threads: T[],
  places: Map<string, Place>,
  filter: { where: string; status: string },
  current: { index: number } | null,
) => {
  const listed: T[] = []
  const orphaned: T[] = []
  let here = 0
  const all = threads.length
  const counts = { open: 0, resolved: 0 }
  for (const thread of threads) {
    const place = places.get(thread.id)!
    const onSlide = place.kind === 'slide' && current !== null && place.index === current.index
    if (onSlide) here += 1
    if (filter.where !== 'all' && !onSlide) continue
    counts[thread.status] += 1
    if (thread.status !== filter.status) continue
    if (place.kind === 'orphaned') orphaned.push(thread)
    else listed.push(thread)
  }
  return { listed, orphaned, here, all, counts }
}
export const slideTarget = (doc: { path: string }, current: Current): SlideTarget => {
  const target: SlideTarget = { type: 'slide', index: current.index, path: doc.path }
  if (current.key !== undefined) target.key = current.key
  return target
}
