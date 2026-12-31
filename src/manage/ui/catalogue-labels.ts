import type { Locale } from '../../i18n'

const en = {
  mine: 'My documents',
  noMine: 'You do not own any document yet',
  favourites: 'Favourites',
  save: 'Save to favourites',
  remove: 'Remove from favourites',
  noFavourites: 'No favourites yet',
  filters: 'Filters',
  findGroup: 'Find a group',
  chooseGroup: 'Choose a group to filter by',
  chooseGroupLead: 'Groups the application lets you see. Some may have no document you can read.',
  filter: 'Filter',
  back: 'Back to artefacts',
}

const fr: typeof en = {
  mine: 'Mes documents',
  noMine: 'Vous n’avez pas encore de document',
  favourites: 'Favoris',
  save: 'Ajouter aux favoris',
  remove: 'Retirer des favoris',
  noFavourites: 'Aucun favori',
  filters: 'Filtres',
  findGroup: 'Rechercher un groupe',
  chooseGroup: 'Choisir un groupe pour filtrer',
  chooseGroupLead:
    'Groupes que l’application vous permet de voir. Certains peuvent n’avoir aucun document que vous pouvez lire.',
  filter: 'Filtrer',
  back: 'Retour aux artefacts',
}

export function catalogueLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
