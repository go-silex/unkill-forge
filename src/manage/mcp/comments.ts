import type { Runtime } from '../../config'
import {
  addCommentInput,
  deleteCommentInput,
  listCommentsInput,
  replyCommentInput,
  setCommentStatusInput,
} from '../../core/comment-input'
import {
  addComment,
  deleteComment,
  editComment,
  replyComment,
  setCommentStatus,
} from '../../core/comment-writes'
import { listComments } from '../../core/comments'
import type { OperationCaller } from '../../core/operation'
import { documentOperation } from './settings'
import { tool } from './tool'

// Each call is one operation: its actor decides the read or the write.
export function commentTools(runtime: Runtime, caller: OperationCaller) {
  const db = runtime.env.DB
  const run = documentOperation(runtime, caller)
  return [
    tool(
      'list_comments',
      'Read comment threads you can see on an artefact, oldest first. Filter by status, slide key or position, or scope. Use nextCursor with the same filters for more.',
      listCommentsInput,
      (input) => run('list_comments', input.slug, ({ actor }, id) => listComments(db, actor, input, id)),
      true,
    ),
    tool(
      'add_comment',
      'Start a plain-text thread on an artefact, slide or exact quote. Internal members and bots default to internal; use shared to include external readers. External members can only post shared threads.',
      addCommentInput,
      (input) => run('add_comment', input.slug, ({ actor }, id) => addComment(db, actor, input, id)),
    ),
    tool(
      'reply_comment',
      'Reply in the thread of a visible root or reply. The new reply stays one level deep and takes the thread’s scope.',
      replyCommentInput,
      (input) => run('reply_comment', input.slug, ({ actor }, id) => replyComment(db, actor, input, id)),
    ),
    tool(
      'edit_comment',
      'Replace the plain-text body of your own comment. Its target and scope stay the same.',
      replyCommentInput,
      (input) => run('edit_comment', input.slug, ({ actor }, id) => editComment(db, actor, input, id)),
    ),
    tool(
      'set_comment_status',
      'Resolve or reopen a thread by its root ID. Only the root author, an Editor or a Manager may change its status.',
      setCommentStatusInput,
      (input) =>
        run('set_comment_status', input.slug, ({ actor }, id) => setCommentStatus(db, actor, input, id)),
    ),
    tool(
      'delete_comment',
      'Erase your comment, or another author’s comment as a Manager. A deleted root stays as a placeholder for its live replies.',
      deleteCommentInput,
      (input) => run('delete_comment', input.slug, ({ actor }, id) => deleteComment(db, actor, input, id)),
    ),
  ]
}
