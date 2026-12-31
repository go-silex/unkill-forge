import type { RemainingAccess } from '../../core/delegated-audience'
import type { Locale } from '../../i18n'

// How Manage explains access to a document in delegated mode. The core decides; this copy never does.
const list = (locale: Locale, kinds: RemainingAccess[], names: Record<RemainingAccess, string>) =>
  new Intl.ListFormat(locale, { type: 'conjunction' }).format(kinds.map((kind) => names[kind]))

const en = {
  context: 'Context',
  detached:
    'This document belongs to a context you are not attached to, so you have no role on it. You cannot open it to external groups or to anyone. You can still give access to an internal group available for it.',
  none: 'This document has no context. You can reduce its access but not open it, and its groups cannot change.',
  independent:
    'Your place in this context comes from the application. Your role applies to this document only if it is open to everyone inside; each other line is independent and gives you no rights on it.',
  internal:
    'You can open documents to its internal people, one of the powers needed to create or restore one',
  identified: 'You can open documents to external groups',
  anonymous: 'You can open documents to anyone, publicly or by link',
  yes: 'Yes',
  no: 'No',
  managersOnly: 'Only a Manager of this document can change who has access.',
  hasGroups: 'There are groups on the access list. Open the groups to see those you may see.',
  noGroups: 'No group has access.',
  changeGroups: 'See and change groups',
  findGroup: 'Find a group to add',
  groupsSeparate: 'To change groups as well, start with one of these. Choices made below are not kept.',
  inside: 'Access inside',
  everyoneInside: 'Everyone inside, with their usual rights',
  chosenInside: 'Only the people and groups chosen here',
  insideHelp:
    'With either choice, the administrators and the owner, while attached to the context, can still read the document.',
  insideClosed:
    'You cannot open this document to everyone inside: this needs the power to open documents to the internal people of its context.',
  remaining: (kinds: RemainingAccess[]) =>
    `The document is still open through ${list('en', kinds, { public: 'public access', groups: 'groups', share_links: 'share links' })}.`,
  publicClosed: 'You cannot make this document public: this needs the power to open documents to anyone.',
  linkClosed: 'You cannot create a share link: this needs the power to open documents to anyone.',
  createLink:
    'Also create a share link: anyone who has it can read the document, even a private one, until it is disabled.',
  review: 'Review access changes',
  editTitle: (slug: string) => `Manage access to ${slug}`,
  editLead: 'Nothing changes until you review and confirm.',
  changed:
    'Access changed since you last saw it. Nothing was saved. Check the current access and choose again.',
  powerMissing:
    'You cannot add this external group: you cannot open documents of this context to external groups.',
  otherGroup: 'Find another group',
  back: (slug: string) => `Back to ${slug}`,
  reviewTitle: 'Review access changes',
  reviewLead: (slug: string) => `Nothing has changed yet for ${slug}.`,
  item: 'Access',
  effect: 'Effect',
  visibility: 'Visibility',
  unchanged: (value: string) => `${value}, unchanged`,
  change: (before: string, after: string) => `${before} → ${after}`,
  added: (level: string) => `Added as ${level}`,
  removed: 'Access removed',
  groups: 'Groups',
  groupsKept: 'All groups kept',
  hidden: 'Groups you cannot see',
  archived: 'archived, gives no access',
  hiddenKept: (count: number) => `${count} ${count === 1 ? 'group' : 'groups'} kept`,
  hiddenRemoved: (count: number) => `${count} ${count === 1 ? 'group' : 'groups'} removed`,
  hiddenArchived: (count: number) => `${count} archived, giving no access`,
  links: 'Share links',
  linksKept: (count: number) =>
    count === 0 ? 'None active' : `${count} active ${count === 1 ? 'link keeps' : 'links keep'} working`,
  linkLimit:
    'Nothing was saved: this document already has the maximum number of active share links. Disable one, then try again.',
  linkCreated: 'One new share link: anyone who has it can read the document until it is disabled',
  ownAccess: 'If your own access comes from something you remove or reduce, you may lose this document.',
  nothing: 'These choices change nothing.',
  confirm: 'Save access',
  cancel: 'Cancel',
  savedLessAccess: 'Access saved. You can still read this document, but no longer manage it.',
  savedWithoutAccess: 'Access saved. You no longer have access to this document.',
  savedUnconfirmed: 'Access saved. Forge could not check whether you still have access to this document.',
  savedLink: 'A share link was also created; a Manager can copy or disable it.',
  restores: 'Restoring brings back',
  restoresNothing: 'Once restored, only its owner and the administrators can open it.',
  shortLinks: 'Short links to them',
  restoredGroups: 'Access of its active groups',
  restorePower:
    'You do not have the power to open all of this access in this context: the restore will be refused.',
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
    `${count} ${count === 1 ? 'group you cannot see is' : 'groups you cannot see are'} on the access list (${active} active, ${inactive} inactive).`,
  removeHidden: (count: number) =>
    count === 1 ? 'Remove the 1 group I cannot see' : `Remove all ${count} groups I cannot see`,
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
    'Ce document appartient à un contexte auquel vous n’êtes pas rattaché : vous n’y avez aucun rôle. Vous ne pouvez pas l’ouvrir à des groupes externes ni à tout le monde. Vous pouvez encore donner accès à un groupe interne disponible pour lui.',
  none: 'Ce document n’a pas de contexte. Vous pouvez réduire ses accès, mais pas l’ouvrir, et ses groupes ne peuvent pas changer.',
  independent:
    'Votre place dans ce contexte vient de l’application. Votre rôle ne s’applique à ce document que s’il est ouvert à toutes les personnes internes ; chaque autre ligne est indépendante et ne vous donne aucun droit sur lui.',
  internal:
    'Vous pouvez ouvrir des documents à ses personnes internes, l’un des pouvoirs exigés pour en créer ou en restaurer un',
  identified: 'Vous pouvez ouvrir des documents à des groupes externes',
  anonymous: 'Vous pouvez ouvrir des documents à tout le monde, en public ou par lien',
  yes: 'Oui',
  no: 'Non',
  managersOnly: 'Seul un Gestionnaire de ce document peut changer qui y a accès.',
  hasGroups:
    'Des groupes sont dans la liste des accès. Ouvrez les groupes pour voir ceux que vous pouvez voir.',
  noGroups: 'Aucun groupe n’a accès.',
  changeGroups: 'Voir et modifier les groupes',
  findGroup: 'Rechercher un groupe à ajouter',
  groupsSeparate:
    'Pour modifier aussi les groupes, commencez par l’une de ces actions. Les choix faits ci-dessous ne sont pas conservés.',
  inside: 'Accès en interne',
  everyoneInside: 'Toutes les personnes internes, avec leurs droits habituels',
  chosenInside: 'Seulement les personnes et les groupes choisis ici',
  insideHelp:
    'Dans les deux cas, les administrateurs et le propriétaire, tant qu’il est rattaché au contexte, peuvent toujours lire le document.',
  insideClosed:
    'Vous ne pouvez pas ouvrir ce document à toutes les personnes internes : il faut pouvoir ouvrir des documents aux personnes internes de son contexte.',
  remaining: (kinds) =>
    `Le document reste ouvert par ${list('fr', kinds, { public: 'l’accès public', groups: 'des groupes', share_links: 'des liens de partage' })}.`,
  publicClosed:
    'Vous ne pouvez pas rendre ce document public : il faut pouvoir ouvrir des documents à tout le monde.',
  linkClosed:
    'Vous ne pouvez pas créer de lien de partage : il faut pouvoir ouvrir des documents à tout le monde.',
  createLink:
    'Créer aussi un lien de partage : toute personne qui l’a peut lire le document, même privé, jusqu’à ce que le lien soit désactivé.',
  review: 'Vérifier les changements d’accès',
  editTitle: (slug) => `Gérer les accès à ${slug}`,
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
  groupsKept: 'Tous les groupes sont conservés',
  hidden: 'Groupes que vous ne pouvez pas voir',
  archived: 'archivé, ne donne aucun accès',
  hiddenKept: (count) => (count === 1 ? '1 groupe conservé' : `${count} groupes conservés`),
  hiddenRemoved: (count) => (count === 1 ? '1 groupe retiré' : `${count} groupes retirés`),
  hiddenArchived: (count) => (count === 1 ? '1 archivé, sans effet' : `${count} archivés, sans effet`),
  links: 'Liens de partage',
  linksKept: (count) =>
    count === 0
      ? 'Aucun lien actif'
      : count === 1
        ? '1 lien actif continue de fonctionner'
        : `${count} liens actifs continuent de fonctionner`,
  linkLimit:
    'Rien n’a été enregistré : ce document a déjà le nombre maximal de liens de partage actifs. Désactivez-en un, puis réessayez.',
  linkCreated:
    'Un nouveau lien de partage : toute personne qui l’a peut lire le document, jusqu’à ce que le lien soit désactivé',
  ownAccess:
    'Si votre propre accès vient de ce que vous retirez ou réduisez, vous pouvez perdre ce document.',
  nothing: 'Ces choix ne changent rien.',
  confirm: 'Enregistrer les accès',
  cancel: 'Annuler',
  savedLessAccess: 'Accès enregistrés. Vous pouvez encore lire ce document, mais plus le gérer.',
  savedWithoutAccess: 'Accès enregistrés. Vous n’avez plus accès à ce document.',
  savedUnconfirmed: 'Accès enregistrés. Forge n’a pas pu vérifier si vous avez encore accès à ce document.',
  savedLink: 'Un lien de partage a aussi été créé ; un Gestionnaire peut le copier ou le désactiver.',
  restores: 'La restauration rétablit',
  restoresNothing: 'Une fois restauré, seuls son propriétaire et les administrateurs pourront l’ouvrir.',
  shortLinks: 'Liens courts vers eux',
  restoredGroups: 'Accès de ses groupes actifs',
  restorePower:
    'Vous n’avez pas le pouvoir d’ouvrir tous ces accès dans ce contexte : la restauration sera refusée.',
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
    `${count} ${count === 1 ? 'groupe que vous ne pouvez pas voir est' : 'groupes que vous ne pouvez pas voir sont'} dans la liste des accès (actifs : ${active}, inactifs : ${inactive}).`,
  removeHidden: (count) =>
    count === 1
      ? 'Retirer le groupe que je ne peux pas voir'
      : `Retirer les ${count} groupes que je ne peux pas voir`,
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
