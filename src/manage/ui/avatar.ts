const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export function avatarInitials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/, 2)
      .map((word) => graphemes.segment(word).containing(0)?.segment)
      .join('')
      .toUpperCase() || '—'
  )
}
