import type { Locale } from '../../i18n'

// How Manage explains access to a document in delegated mode. The core decides; this copy never does.
const en = {
  context: 'Context',
  detached:
    'This document belongs to a context you are not attached to, so you inherit no rank on it. You cannot open it to external groups or to anyone. You can still give access to an internal group available for it.',
  none: 'This document has no context. You can reduce its access but not open it, and its groups cannot change.',
  independent:
    'Your place in this context comes from the application. Your inherited rank applies to this document; each other line is independent and gives you no rights on it.',
  internal:
    'You can open documents to its internal people, one of the powers needed to create or restore one',
  identified: 'You can open documents to external groups',
  anonymous: 'You can open documents to anyone, publicly or by link',
  yes: 'Yes',
  no: 'No',
  managersOnly: 'Only a Manager of this document can change who has access.',
  hasGroups: 'This document has group grants. Open the groups to see those you may see.',
  noGroups: 'No group has access.',
  changeGroups: 'See and change groups',
  findGroup: 'Find a group to add',
  groupsSeparate: 'To change groups as well, start with one of these. Choices made below are not kept.',
  publicClosed: 'You cannot make this document public: this needs the power to open documents to anyone.',
  linkClosed: 'You cannot create a share link: this needs the power to open documents to anyone.',
  createLink: 'Also create a share link: anyone with its URL can read the document, even a private one.',
  review: 'Review changes',
  editTitle: (slug: string) => `Access to ${slug}`,
  editLead: 'Nothing changes until you review and confirm.',
  changed:
    'Access changed since you last saw it. Nothing was saved. Check the current access and choose again.',
  powerMissing:
    'You cannot add this external group: you cannot open documents of this context to external groups.',
  otherGroup: 'Find another group',
  back: (slug: string) => `Back to ${slug}`,
  reviewTitle: 'Review changes to access',
  reviewLead: (slug: string) => `Nothing has changed yet for ${slug}.`,
  item: 'Access',
  effect: 'Effect',
  visibility: 'Visibility',
  unchanged: (value: string) => `${value}, unchanged`,
  change: (before: string, after: string) => `${before} → ${after}`,
  added: (level: string) => `Added as ${level}`,
  removed: 'Access removed',
  groups: 'Groups',
  groupsKept: 'All grants kept',
  hidden: 'Groups you cannot see',
  archived: 'archived, gives no access',
  hiddenKept: (count: number) => `${count} ${count === 1 ? 'grant' : 'grants'} kept`,
  hiddenRemoved: (count: number) => `${count} ${count === 1 ? 'grant' : 'grants'} removed`,
  hiddenArchived: (count: number) => `${count} archived, giving no access`,
  links: 'Share links',
  linksKept: (count: number) =>
    count === 0 ? 'None active' : `${count} active ${count === 1 ? 'link keeps' : 'links keep'} working`,
  linkLimit:
    'Nothing was saved: this document already has the maximum number of active share links. Revoke one, then try again.',
  linkCreated: 'One new link, readable by anyone who has its URL',
  ownAccess: 'If your own access comes from something you remove or reduce, you may lose this document.',
  nothing: 'These choices change nothing.',
  confirm: 'Confirm changes',
  cancel: 'Cancel',
  savedLessAccess: 'Access updated. You can still read this document, but no longer manage it.',
  savedWithoutAccess: 'Access updated. You no longer have access to this document.',
  savedUnconfirmed: 'Access updated. Forge could not check whether you still have access to this document.',
  savedLink: 'A share link was also created; a Manager can copy or revoke it.',
  restores: 'Restoring brings back',
  shortLinks: 'Short links to them',
  restoredGroups: 'Group access',
  restorePower:
    'Restoring needs the power to open documents to the internal people of this context and, for public access or share links, the power to open them to anyone. You lack one of them: the restore will be refused.',
  restoreGroups:
    'You cannot open documents of this context to external groups: if one of its groups is external and active, the restore will be refused.',
  restoreUnbound: 'This document has no context, so nothing of this access can be brought back.',
  unavailable: {
    ceiling_route: 'Not available to a service',
    power_missing: 'Unavailable: you cannot open to external groups',
    target_not_eligible: 'Unavailable for this document',
  },
  findLead: 'Groups the application lets you see. Choosing one changes nothing yet.',
  remove: 'Remove access',
  archivedChoice: 'archived group: keep or remove only',
  newGroup: 'New',
  chooseAccess: 'Choose an access level',
  doNotAdd: 'Do not add',
  choiceLost: 'The group you chose cannot be added. Search again to see the groups available to you.',
  hiddenGrants: (count: number, active: number, inactive: number) =>
    `${count} ${count === 1 ? 'grant' : 'grants'} to groups you cannot see (${active} active, ${inactive} inactive).`,
  removeHidden: (count: number) =>
    count === 1
      ? 'Remove the 1 grant to a group I cannot see'
      : `Remove all ${count} grants to groups I cannot see`,
  hiddenHelp: 'Leave this unchecked to keep them. You cannot remove them one by one or undo it here.',
  search: 'Search groups',
  submit: 'Search',
  empty: 'No groups found.',
  action: 'Action',
  add: 'Add',
  addTo: (slug: string) => `Choose a group for ${slug}`,
}

const fr: typeof en = {
  context: 'Contexte',
  detached:
    'Ce document appartient à un contexte auquel vous n’êtes pas rattaché : vous n’y héritez d’aucun rang. Vous ne pouvez pas l’ouvrir à des groupes externes ni à tout le monde. Vous pouvez encore donner accès à un groupe interne disponible pour lui.',
  none: 'Ce document n’a pas de contexte. Vous pouvez réduire ses accès, mais pas l’ouvrir, et ses groupes ne peuvent pas changer.',
  independent:
    'Votre place dans ce contexte vient de l’application. Votre rang hérité s’applique à ce document ; chaque autre ligne est indépendante et ne vous donne aucun droit sur lui.',
  internal:
    'Vous pouvez ouvrir des documents à ses personnes internes, l’un des pouvoirs exigés pour en créer ou en restaurer un',
  identified: 'Vous pouvez ouvrir des documents à des groupes externes',
  anonymous: 'Vous pouvez ouvrir des documents à tout le monde, en public ou par lien',
  yes: 'Oui',
  no: 'Non',
  managersOnly: 'Seul un Gestionnaire de ce document peut changer qui y a accès.',
  hasGroups:
    'Des accès par groupe existent sur ce document. Ouvrez les groupes pour voir ceux que vous pouvez voir.',
  noGroups: 'Aucun groupe n’a accès.',
  changeGroups: 'Voir et modifier les groupes',
  findGroup: 'Rechercher un groupe à ajouter',
  groupsSeparate:
    'Pour modifier aussi les groupes, commencez par l’une de ces actions. Les choix faits ci-dessous ne sont pas conservés.',
  publicClosed:
    'Vous ne pouvez pas rendre ce document public : il faut pouvoir ouvrir des documents à tout le monde.',
  linkClosed:
    'Vous ne pouvez pas créer de lien de partage : il faut pouvoir ouvrir des documents à tout le monde.',
  createLink:
    'Créer aussi un lien de partage : toute personne qui a son URL peut lire le document, même privé.',
  review: 'Vérifier les changements',
  editTitle: (slug) => `Accès à ${slug}`,
  editLead: 'Rien ne change avant votre vérification et votre confirmation.',
  changed:
    'Les accès ont changé depuis votre dernier affichage. Rien n’a été enregistré. Vérifiez les accès actuels et refaites vos choix.',
  powerMissing:
    'Vous ne pouvez pas ajouter ce groupe externe : vous ne pouvez pas ouvrir les documents de ce contexte à des groupes externes.',
  otherGroup: 'Rechercher un autre groupe',
  back: (slug) => `Retour à ${slug}`,
  reviewTitle: 'Vérifier les changements d’accès',
  reviewLead: (slug) => `Rien n’a encore changé pour ${slug}.`,
  item: 'Accès',
  effect: 'Effet',
  visibility: 'Visibilité',
  unchanged: (value) => `${value}, inchangé`,
  change: (before, after) => `${before} → ${after}`,
  added: (level) => `Ajouté comme ${level}`,
  removed: 'Accès retiré',
  groups: 'Groupes',
  groupsKept: 'Tous les accès accordés sont conservés',
  hidden: 'Groupes que vous ne pouvez pas voir',
  archived: 'archivé, ne donne aucun accès',
  hiddenKept: (count) => (count === 1 ? '1 accès accordé conservé' : `${count} accès accordés conservés`),
  hiddenRemoved: (count) => (count === 1 ? '1 accès accordé retiré' : `${count} accès accordés retirés`),
  hiddenArchived: (count) => (count === 1 ? '1 archivé, sans effet' : `${count} archivés, sans effet`),
  links: 'Liens de partage',
  linksKept: (count) =>
    count === 0
      ? 'Aucun lien actif'
      : count === 1
        ? '1 lien actif continue de fonctionner'
        : `${count} liens actifs continuent de fonctionner`,
  linkLimit:
    'Rien n’a été enregistré : ce document a déjà le nombre maximal de liens de partage actifs. Révoquez-en un, puis réessayez.',
  linkCreated: 'Un nouveau lien, lisible par toute personne qui a son URL',
  ownAccess:
    'Si votre propre accès vient de ce que vous retirez ou réduisez, vous pouvez perdre ce document.',
  nothing: 'Ces choix ne changent rien.',
  confirm: 'Confirmer les changements',
  cancel: 'Annuler',
  savedLessAccess: 'Accès mis à jour. Vous pouvez encore lire ce document, mais plus le gérer.',
  savedWithoutAccess: 'Accès mis à jour. Vous n’avez plus accès à ce document.',
  savedUnconfirmed: 'Accès mis à jour. Forge n’a pas pu vérifier si vous avez encore accès à ce document.',
  savedLink: 'Un lien de partage a aussi été créé ; un Gestionnaire peut le copier ou le révoquer.',
  restores: 'La restauration rétablit',
  shortLinks: 'Liens courts vers eux',
  restoredGroups: 'Accès par groupe',
  restorePower:
    'La restauration exige le pouvoir d’ouvrir des documents aux personnes internes de ce contexte et, pour l’accès public ou les liens de partage, celui de les ouvrir à tout le monde. Il vous en manque un : la restauration sera refusée.',
  restoreGroups:
    'Vous ne pouvez pas ouvrir les documents de ce contexte à des groupes externes : si l’un de ses groupes est externe et actif, la restauration sera refusée.',
  restoreUnbound: 'Ce document n’a pas de contexte : aucun de ces accès ne peut être rétabli.',
  unavailable: {
    ceiling_route: 'Indisponible pour un service',
    power_missing: 'Indisponible : vous ne pouvez pas ouvrir à des groupes externes',
    target_not_eligible: 'Indisponible pour ce document',
  },
  findLead: 'Groupes que l’application vous permet de voir. En choisir un ne change encore rien.',
  remove: 'Retirer l’accès',
  archivedChoice: 'groupe archivé : conserver ou retirer uniquement',
  newGroup: 'Nouveau',
  chooseAccess: 'Choisir un niveau d’accès',
  doNotAdd: 'Ne pas ajouter',
  choiceLost:
    'Le groupe choisi ne peut pas être ajouté. Relancez la recherche pour voir les groupes disponibles.',
  hiddenGrants: (count, active, inactive) =>
    `${count} accès ${count === 1 ? 'accordé' : 'accordés'} à des groupes que vous ne pouvez pas voir (actifs : ${active}, inactifs : ${inactive}).`,
  removeHidden: (count) =>
    count === 1
      ? 'Retirer l’accès du groupe que je ne peux pas voir'
      : `Retirer les ${count} accès des groupes que je ne peux pas voir`,
  hiddenHelp:
    'Laissez cette case décochée pour les conserver. Vous ne pouvez ni les retirer un par un ni annuler ici.',
  search: 'Rechercher des groupes',
  submit: 'Rechercher',
  empty: 'Aucun groupe trouvé.',
  action: 'Action',
  add: 'Ajouter',
  addTo: (slug) => `Choisir un groupe pour ${slug}`,
}

export function delegatedAccessLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
