import { z } from 'zod'
import { ArtefactError } from './artefact-error'
import { checkPath } from './artefact-head'

const scope = z.enum(['internal', 'shared'])
const status = z.enum(['open', 'resolved'])
export type CommentScope = z.output<typeof scope>
export type CommentStatus = z.output<typeof status>

const slug = z.string().describe('Artefact slug')
const id = z.string().describe('Comment ID returned by Forge')
const body = z.string().describe('Plain text, 1–5,000 characters after trimming')
const key = z
  .string()
  .regex(/^[\s\S]{1,100}$/u)
  .refine((value) => value.isWellFormed())
const index = z.int().min(1).max(10_000)
const slideFields = { key: key.optional(), index: index.optional() }
const slide = z
  .strictObject(slideFields)
  .refine(({ key, index }) => key !== undefined || index !== undefined)
  .describe('A slide key, a 1-based position, or both')
const path = z.string().optional().describe('Document path inside the artefact; defaults to its entry')
const target = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('artefact') }),
  z
    .strictObject({ type: z.literal('slide'), ...slideFields, path })
    .refine(({ key, index }) => key !== undefined || index !== undefined)
    .describe('Include a slide key, a 1-based position, or both'),
  z.strictObject({
    type: z.literal('quote'),
    exact: z.string().regex(/^[\s\S]{1,1000}$/u),
    prefix: z
      .string()
      .regex(/^[\s\S]{0,64}$/u)
      .optional(),
    suffix: z
      .string()
      .regex(/^[\s\S]{0,64}$/u)
      .optional(),
    slide: slide.optional(),
    element: z
      .string()
      .regex(/^[\s\S]{1,1000}$/u)
      .optional()
      .describe('CSS path'),
    path,
  }),
])

export const listCommentsInput = z.strictObject({
  slug,
  status: status.optional(),
  slide: z.union([key, index]).optional(),
  scope: scope.optional(),
  cursor: z.string().optional(),
})
export const addCommentInput = z.strictObject({
  slug,
  body,
  target: target.optional(),
  scope: scope.optional(),
})
export const replyCommentInput = z.strictObject({ slug, id, body })
export const editCommentInput = replyCommentInput
export const setCommentStatusInput = z.strictObject({ slug, id, status })
export const deleteCommentInput = z.strictObject({ slug, id })

type Slide = z.output<typeof slide>
export type StoredCommentTarget = {
  path?: string
  slide?: Slide
  element?: { type: 'CssSelector'; value: string }
  point?: { x: number; y: number }
  quote?: { type: 'TextQuoteSelector'; exact: string; prefix?: string; suffix?: string }
}

export function checkCommentBody(body: string) {
  const trimmed = body.trim()
  if (!/^.{1,5000}$/su.test(trimmed) || !trimmed.isWellFormed() || trimmed.includes('\0')) {
    throw new ArtefactError('invalid_input', 'Use 1–5,000 characters of plain text after trimming')
  }
  return trimmed
}

const encoder = new TextEncoder()

export function encodeCommentTarget(input: z.output<typeof target> | undefined): string {
  if (!input || input.type === 'artefact') return '{}'
  if (input.path !== undefined) checkPath(input.path)
  let stored: StoredCommentTarget
  if (input.type === 'slide') {
    stored = { path: input.path, slide: { key: input.key, index: input.index } }
  } else {
    const { path, exact, prefix, suffix, slide, element } = input
    if (!exact.isWellFormed() || [prefix, suffix, element].some((value) => value?.isWellFormed() === false)) {
      throw new ArtefactError('invalid_input', 'The comment target must be valid Unicode')
    }
    stored = {
      path,
      slide,
      element: element === undefined ? undefined : { type: 'CssSelector', value: element },
      quote: { type: 'TextQuoteSelector', exact, prefix, suffix },
    }
  }
  const json = JSON.stringify(stored)
  if (encoder.encode(json).byteLength > 4096) {
    throw new ArtefactError('invalid_input', 'A comment target may use at most 4 KiB')
  }
  return json
}
