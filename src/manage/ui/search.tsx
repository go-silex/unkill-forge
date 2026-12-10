import { catalogueQueryLimit } from '../../core/catalogue-search'
import { NavIcon } from './nav-icons'

// A plain GET form, so search works without JavaScript; the page script only adds the shortcut.
export function TraySearch({ label, placeholder }: { label: string; placeholder: string }) {
  return (
    <search>
      <form class="forge-search" action="/artefacts" method="get">
        <NavIcon name="search" class="forge-search__icon" />
        <input
          class="forge-search__input"
          type="search"
          name="q"
          maxlength={catalogueQueryLimit}
          placeholder={placeholder}
          aria-label={label}
          data-forge-search=""
        />
        <kbd class="forge-search__key" hidden data-forge-search-key="">
          Ctrl K
        </kbd>
      </form>
    </search>
  )
}
