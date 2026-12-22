import type { Runtime } from '../../config'
import type { Actor } from '../../core/actor-projection'
import {
  addCommentInput,
  deleteCommentInput,
  listCommentsInput,
  replyCommentInput,
  setCommentStatusInput,
} from '../../core/comment-input'
import {
  addComment,
  commentNotFound,
  deleteComment,
  editComment,
  replyComment,
  setCommentStatus,
} from '../../core/comment-writes'
import { listComments } from '../../core/comments'
import { documentRuntime } from '../../core/mcp-authority'
import { type OperationCaller, runOperation } from '../../core/operation'
import { tool } from './tool'

// Each call is one operation: its actor decides the read or the write, on the document the slug named
// on arrival.
export function commentTools(runtime: Runtime, caller: OperationCaller) {
  const call = async <T>(name: string, slug: string, run: (db: D1Database, actor: Actor) => Promise<T>) => {
    const on = await documentRuntime(runtime, slug, name === 'list_comments' ? undefined : commentNotFound)
    return runOperation(on, `mcp.${name}`, caller, ({ actor }) => run(on.env.DB, actor))
  }
  return [
    tool(
      'list_comments',
      'Read comment threads you can see on an artefact, oldest first. Filter by status, slide key or position, or scope. Use nextCursor with the same filters for more.',
      listCommentsInput,
      (input) => call('list_comments', input.slug, (db, actor) => listComments(db, actor, input)),
      true,
    ),
    tool(
      'add_comment',
      'Start a plain-text thread on an artefact, slide or exact quote. Internal members and bots default to internal; use shared to include external readers. External members can only post shared threads.',
      addCommentInput,
      (input) => call('add_comment', input.slug, (db, actor) => addComment(db, actor, input)),
    ),
    tool(
      'reply_comment',
      'Reply in the thread of a visible root or reply. The new reply stays one level deep and takes the thread’s scope.',
      replyCommentInput,
      (input) => call('reply_comment', input.slug, (db, actor) => replyComment(db, actor, input)),
    ),
    tool(
      'edit_comment',
      'Replace the plain-text body of your own comment. Its target and scope stay the same.',
      replyCommentInput,
      (input) => call('edit_comment', input.slug, (db, actor) => editComment(db, actor, input)),
    ),
    tool(
      'set_comment_status',
      'Resolve or reopen a thread by its root ID. Only the root author, an Editor or a Manager may change its status.',
      setCommentStatusInput,
      (input) => call('set_comment_status', input.slug, (db, actor) => setCommentStatus(db, actor, input)),
    ),
    tool(
      'delete_comment',
      'Erase your comment, or another author’s comment as a Manager. A deleted root stays as a placeholder for its live replies.',
      deleteCommentInput,
      (input) => call('delete_comment', input.slug, (db, actor) => deleteComment(db, actor, input)),
    ),
  ]
}
