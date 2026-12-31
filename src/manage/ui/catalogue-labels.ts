import type { Locale } from '../../i18n'

const en = {
  mine: 'My documents',
  noMine: 'You do not own any document yet',
  favourites: 'Favourites',
  save: 'Save to favourites',
  remove: 'Remove from favourites',
  noFavourites: 'No favourites yet',
  filters: 'Filters',
  state: 'Status',
  active: 'Active documents',
  archived: 'Archived documents',
  allFolders: 'All folders',
  unfiled: 'Unfiled',
  unavailableFolder: 'Unavailable folder',
  emptyFolder: 'This folder is empty',
  empty: 'Empty',
  recentDocuments: 'Recent documents',
  documentCount: (count: number, shown: string) => `${shown} document${count === 1 ? '' : 's'}`,
}

const fr: typeof en = {
  mine: 'Mes documents',
  noMine: 'Vous n’avez pas encore de document',
  favourites: 'Favoris',
  save: 'Ajouter aux favoris',
  remove: 'Retirer des favoris',
  noFavourites: 'Aucun favori',
  filters: 'Filtres',
  state: 'État',
  active: 'Documents actifs',
  archived: 'Documents archivés',
  allFolders: 'Tous les dossiers',
  unfiled: 'Non classés',
  unavailableFolder: 'Dossier indisponible',
  emptyFolder: 'Ce dossier est vide',
  empty: 'Vide',
  recentDocuments: 'Documents récents',
  documentCount: (count, shown) => `${shown} document${count < 2 ? '' : 's'}`,
}

export function catalogueLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
