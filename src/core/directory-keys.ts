export function validDirectoryString(value: string, limit: number): boolean {
  if (!value || value.length > limit * 2 || value.includes('\0') || !value.isWellFormed()) return false
  if (value.length <= limit) return true
  for (const _ of value) if (--limit < 0) return false
  return true
}

export function validDirectorySubject(value: string): boolean {
  return validDirectoryString(value, 255)
}
