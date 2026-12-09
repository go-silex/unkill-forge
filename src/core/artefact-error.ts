type ErrorCode = 'not_found' | 'forbidden' | 'conflict' | 'invalid_input' | 'too_large'

export class ArtefactError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly extra?: { currentRevision: number } | { matches: number },
  ) {
    super(message)
  }
}

export class CommentRateLimitError extends Error {
  readonly code = 'rate_limited'

  constructor() {
    super('The comment posting rate has been reached')
  }
}
