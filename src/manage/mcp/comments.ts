import {
  addCommentInput,
  deleteCommentInput,
  editCommentInput,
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
import { tool } from './tool'

export function commentTools(db: D1Database, memberId: string) {
  return [
    tool(
      'list_comments',
      'Read comment threads you can see on an artefact, oldest first. Filter by status, slide key or position, or scope. Use nextCursor with the same filters for more.',
      listCommentsInput,
      (input) => listComments(db, memberId, input),
      true,
    ),
    tool(
      'add_comment',
      'Start a plain-text thread on an artefact, slide or exact quote. Internal members and bots default to internal; use shared to include external readers. External members can only post shared threads.',
      addCommentInput,
      (input) => addComment(db, memberId, input),
    ),
    tool(
      'reply_comment',
      'Reply in the thread of a visible root or reply. The new reply stays one level deep and takes the thread’s scope.',
      replyCommentInput,
      (input) => replyComment(db, memberId, input),
    ),
    tool(
      'edit_comment',
      'Replace the plain-text body of your own comment. Its target and scope stay the same.',
      editCommentInput,
      (input) => editComment(db, memberId, input),
    ),
    tool(
      'set_comment_status',
      'Resolve or reopen a thread by its root ID. Only the root author, an Editor or a Manager may change its status.',
      setCommentStatusInput,
      (input) => setCommentStatus(db, memberId, input),
    ),
    tool(
      'delete_comment',
      'Erase your comment, or another author’s comment as a Manager. A deleted root stays as a placeholder for its live replies.',
      deleteCommentInput,
      (input) => deleteComment(db, memberId, input),
    ),
  ]
}
