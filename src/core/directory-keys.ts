export function validDirectoryString(value: string, limit: number): boolean {
  if (!value || value.length > limit * 2 || value.includes('\0') || !value.isWellFormed()) return false
  if (value.length <= limit) return true
  for (const _ of value) if (--limit < 0) return false
  return true
}

export function isDirectoryDotSegment(value: string): boolean {
  return value === '.' || value === '..'
}

export function validDirectorySubject(value: string): boolean {
  return !isDirectoryDotSegment(value) && validDirectoryString(value, 255)
}
