// Decorative 16px line icons for the Manage tray and the document bar, drawn in currentColor.
const paths = {
  artefacts: 'M8 2 14 5 8 8 2 5Z M2 8.5 8 11.5 14 8.5 M2 11.5 8 14.5 14 11.5',
  create: 'M8 3v10 M3 8h10',
  person: 'M8 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M2.5 14a5.5 5.5 0 0 1 11 0',
  favourites: 'M8 1.8 9.9 5.7l4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6Z',
  admin: 'M2 5h5 M11 5h3 M9 3v4 M2 11h3 M9 11h5 M7 9v4',
  folder: 'M2 4.5v8h12v-7H8L6.5 3.5H2Z',
  short: 'M6.5 9.5 9.5 6.5 M8.5 4.5 10 3a2.5 2.5 0 0 1 3.5 3.5L12 8 M7.5 11.5 6 13a2.5 2.5 0 0 1-3.5-3.5L4 8',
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
