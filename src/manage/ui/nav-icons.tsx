// Decorative 16px line icons for the Manage tray, drawn in currentColor.
const paths = {
  artefacts: 'M8 2 14 5 8 8 2 5Z M2 8.5 8 11.5 14 8.5 M2 11.5 8 14.5 14 11.5',
  create: 'M8 3v10 M3 8h10',
  person: 'M8 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M2.5 14a5.5 5.5 0 0 1 11 0',
  favourites: 'M8 1.8 9.9 5.7l4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6Z',
  admin: 'M2 5h5 M11 5h3 M9 3v4 M2 11h3 M9 11h5 M7 9v4',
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
