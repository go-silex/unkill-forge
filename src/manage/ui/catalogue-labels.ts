import type { Locale } from '../../i18n'

const en = {
  favourites: 'Favourites',
  save: 'Save to favourites',
  remove: 'Remove from favourites',
  noFavourites: 'No favourites yet',
  filters: 'Filters',
}

const fr: typeof en = {
  favourites: 'Favoris',
  save: 'Ajouter aux favoris',
  remove: 'Retirer des favoris',
  noFavourites: 'Aucun favori',
  filters: 'Filtres',
}

export function catalogueLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
