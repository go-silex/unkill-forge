import type { Locale } from '../../i18n'

const en = {
  access: 'Access',
  remove: 'Remove access',
  archivedChoice: 'archived group: keep or remove only',
  newGroup: 'New',
  chooseAccess: 'Choose an access level',
  doNotAdd: 'Do not add',
  choiceLost: 'A group you chose can no longer be added. Search again to see the groups available to you.',
  find: 'Find a group to add',
  findHelp: 'Choose groups before you edit this form: finding one opens another page.',
  hidden: (count: number, active: number, inactive: number) =>
    `${count} ${count === 1 ? 'grant' : 'grants'} to groups you cannot see (${active} active, ${inactive} inactive).`,
  removeHidden: (count: number) =>
    count === 1
      ? 'Remove the 1 grant to a group I cannot see'
      : `Remove all ${count} grants to groups I cannot see`,
  hiddenHelp: 'Leave this unchecked to keep them. You cannot remove them one by one or undo it here.',
  lead: 'Groups the application lets you see. Their members are managed there.',
  search: 'Search groups',
  submit: 'Search',
  empty: 'No groups found.',
  action: 'Action',
  add: 'Add',
  chosen: 'Chosen',
  addTo: (slug: string) => `Choose a group for ${slug}`,
  back: (slug: string) => `Back to ${slug}`,
}

const fr: typeof en = {
  access: 'Accès',
  remove: 'Retirer l’accès',
  archivedChoice: 'groupe archivé : conserver ou retirer uniquement',
  newGroup: 'Nouveau',
  chooseAccess: 'Choisir un niveau d’accès',
  doNotAdd: 'Ne pas ajouter',
  choiceLost:
    'Un groupe choisi ne peut plus être ajouté. Relancez la recherche pour voir les groupes disponibles.',
  find: 'Rechercher un groupe à ajouter',
  findHelp: 'Choisissez les groupes avant de modifier ce formulaire : la recherche ouvre une autre page.',
  hidden: (count, active, inactive) =>
    `${count} accès ${count === 1 ? 'accordé' : 'accordés'} à des groupes que vous ne pouvez pas voir (actifs : ${active}, inactifs : ${inactive}).`,
  removeHidden: (count) =>
    count === 1
      ? 'Retirer l’accès du groupe que je ne peux pas voir'
      : `Retirer les ${count} accès des groupes que je ne peux pas voir`,
  hiddenHelp:
    'Laissez cette case décochée pour les conserver. Vous ne pouvez ni les retirer un par un ni annuler ici.',
  lead: 'Groupes que l’application vous permet de voir. Leurs membres se gèrent dans l’application.',
  search: 'Rechercher des groupes',
  submit: 'Rechercher',
  empty: 'Aucun groupe trouvé.',
  action: 'Action',
  add: 'Ajouter',
  chosen: 'Choisi',
  addTo: (slug) => `Choisir un groupe pour ${slug}`,
  back: (slug) => `Retour à ${slug}`,
}

export function delegatedAccessLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
