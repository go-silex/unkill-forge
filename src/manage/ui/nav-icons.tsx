// Decorative 16px line icons for the Manage tray and the document bar, drawn in currentColor.
const paths = {
  artefacts: 'M8 2 14 5 8 8 2 5Z M2 8.5 8 11.5 14 8.5 M2 11.5 8 14.5 14 11.5',
  short: 'M6.5 9.5 9.5 6.5 M8.5 4.5 10 3a2.5 2.5 0 0 1 3.5 3.5L12 8 M7.5 11.5 6 13a2.5 2.5 0 0 1-3.5-3.5L4 8',
  members:
    'M5 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z M1.5 13.5a3.5 3.5 0 0 1 7 0 M10.5 3.6a2.5 2.5 0 0 1 0 4.8 M12 10.15a3.5 3.5 0 0 1 2.5 3.35',
  bots: 'M4.5 5.5h7A1.5 1.5 0 0 1 13 7v5a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 12V7a1.5 1.5 0 0 1 1.5-1.5Z M8 5.5v-3 M6 9v1 M10 9v1',
  deleted: 'M2.5 4.5h11 M6 4.5v-2h4v2 M4 4.5l.75 9h6.5l.75-9 M6.75 7v4 M9.25 7v4',
  redirects: 'M3 2.5V7a3 3 0 0 0 3 3h7.5 M10.5 7l3 3-3 3',
  reset: 'M8.5 7.5a3 3 0 1 0-3 3 3 3 0 0 0 3-3Z M8.5 7.5h5V10 M11 7.5v2',
  back: 'M9.5 3 4.5 8l5 5',
  comment: 'M2.5 3h11v7.5H7L4 13.5v-3H2.5Z',
  details: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12Z M8 7.5v3.5 M8 5v.1',
  fullscreen: 'M2.5 6V2.5H6 M10 2.5h3.5V6 M13.5 10v3.5H10 M6 13.5H2.5V10',
  next: 'M6.5 3l5 5-5 5',
  present: 'M2 3h12v7.5H2Z M8 10.5V13 M5.5 13.5h5',
  search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z M10.25 10.25 13.5 13.5',
} as const

export type NavIconName = keyof typeof paths

export function NavIcon({ name, class: className }: { name: NavIconName; class: string }) {
  return (
    <svg class={className} aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
      <path
        d={paths[name]}
        fill="none"
        stroke="currentColor"
        stroke-width="1.25"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  )
}
