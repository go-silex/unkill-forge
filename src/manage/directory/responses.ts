export function directoryJson(data: unknown, status = 200, challenge?: string): Response {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(challenge && { 'WWW-Authenticate': challenge }),
  }
  return Response.json(data, { status, headers })
}

export function directoryError(status: number, code: string, message: string): Response {
  return directoryJson(
    { error: { code, message } },
    status,
    status === 401 ? 'Bearer realm="forge-directory"' : undefined,
  )
}
