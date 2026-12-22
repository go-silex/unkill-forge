type ErrorCode = 'not_found' | 'forbidden' | 'conflict' | 'invalid_input' | 'too_large'

export class ArtefactError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly extra?: { currentRevision: number } | { matches: number } | { reason: string },
  ) {
    super(message)
  }
}

// The caller has no access to the artefact holding this slug. It answers like any unavailable slug,
// so it discloses nothing, but the operation's audit records a denial.
export class HiddenArtefactError extends ArtefactError {
  constructor() {
    super('conflict', 'The slug is unavailable')
  }
}

export class CommentRateLimitError extends Error {
  readonly code = 'rate_limited'

  constructor() {
    super('The comment posting rate has been reached')
  }
}
