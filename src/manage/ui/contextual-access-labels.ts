import type { Locale } from '../../i18n'

// How Manage explains sharing under contract version 2. The core decides; this copy never does.
const en = {
  context: 'Context',
  detached:
    'This document belongs to a context you are not attached to. You cannot raise its internal access or open it to external groups or to anyone. You can still give access to an internal group available for it.',
  none: 'This document has no context. You can reduce its access but not open it, and its groups cannot change.',
  independent:
    'Your place in this context comes from the application. Each line is independent, and none gives you rights on this document.',
  receives: 'You receive its internal documents',
  internal: 'You can open documents to its internal people',
  identified: 'You can open documents to external groups',
  anonymous: 'You can open documents to anyone, publicly or by link',
  yes: 'Yes',
  no: 'No',
  managersOnly: 'Only a Manager of this document can change who has access.',
  internalReach:
    'Internal access reaches only the people who receive the internal documents of this context.',
  hasGroups: 'Some groups have access. Open the groups to see those you may see.',
  noGroups: 'No group has access.',
  changeGroups: 'See and change groups',
  findGroup: 'Find a group to add',
  groupsSeparate: 'To change groups as well, start with one of these. Choices made below are not kept.',
  publicClosed: 'You cannot make this document public: this needs the power to open documents to anyone.',
  internalClosed:
    'You cannot raise internal access: this needs the power to open documents to internal people.',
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
  internalAccess: 'Internal access',
  unchanged: (value: string) => `${value}, unchanged`,
  change: (before: string, after: string) => `${before} → ${after}`,
  added: (level: string) => `Added as ${level}`,
  removed: 'Access removed',
  groups: 'Groups',
  groupsKept: 'All group access kept',
  hidden: 'Groups you cannot see',
  archived: 'archived, gives no access',
  hiddenKept: (count: number) => `Access kept for ${count} ${count === 1 ? 'group' : 'groups'}`,
  hiddenRemoved: (count: number) => `Access removed for ${count} ${count === 1 ? 'group' : 'groups'}`,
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
  shortLinks: 'Short links to them',
  restoresNothing: 'Restoring opens this document to nobody but its owner.',
  restoredGroups: 'Group access',
  restorePower:
    'You lack a power for some of this access in the document’s context. The restore will be refused.',
  restoreGroups:
    'You cannot open documents of this context to external groups: if one of its groups is external and active, the restore will be refused.',
  restoreUnbound: 'This document has no context, so nothing of this access can be brought back.',
  unavailable: {
    ceiling_route: 'Not available to a service',
    power_missing: 'Unavailable: you cannot open to external groups',
    target_not_eligible: 'Unavailable for this document',
  },
  findLead: 'Groups the application lets you see. Choosing one changes nothing yet.',
}

const fr: typeof en = {
  context: 'Contexte',
  detached:
    'Ce document appartient à un contexte auquel vous n’êtes pas rattaché. Vous ne pouvez pas augmenter son accès interne, ni l’ouvrir à des groupes externes ou à tout le monde. Vous pouvez encore donner accès à un groupe interne disponible pour lui.',
  none: 'Ce document n’a pas de contexte. Vous pouvez réduire ses accès, mais pas l’ouvrir, et ses groupes ne peuvent pas changer.',
  independent:
    'Votre place dans ce contexte vient de l’application. Chaque ligne est indépendante et aucune ne vous donne de droits sur ce document.',
  receives: 'Vous recevez ses documents internes',
  internal: 'Vous pouvez ouvrir des documents à ses personnes internes',
  identified: 'Vous pouvez ouvrir des documents à des groupes externes',
  anonymous: 'Vous pouvez ouvrir des documents à tout le monde, en public ou par lien',
  yes: 'Oui',
  no: 'Non',
  managersOnly: 'Seul un Gestionnaire de ce document peut changer qui y a accès.',
  internalReach:
    'L’accès interne ne concerne que les personnes qui reçoivent les documents internes de ce contexte.',
  hasGroups: 'Des groupes ont accès à ce document. Ouvrez les groupes pour voir ceux que vous pouvez voir.',
  noGroups: 'Aucun groupe n’a accès.',
  changeGroups: 'Voir et modifier les groupes',
  findGroup: 'Rechercher un groupe à ajouter',
  groupsSeparate:
    'Pour modifier aussi les groupes, commencez par l’une de ces actions. Les choix faits ci-dessous ne sont pas conservés.',
  publicClosed:
    'Vous ne pouvez pas rendre ce document public : il faut pouvoir ouvrir des documents à tout le monde.',
  internalClosed:
    'Vous ne pouvez pas augmenter l’accès interne : il faut pouvoir ouvrir des documents aux personnes internes.',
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
  internalAccess: 'Accès interne',
  unchanged: (value) => `${value}, inchangé`,
  change: (before, after) => `${before} → ${after}`,
  added: (level) => `Ajouté comme ${level}`,
  removed: 'Accès retiré',
  groups: 'Groupes',
  groupsKept: 'Tous les accès par groupe sont conservés',
  hidden: 'Groupes que vous ne pouvez pas voir',
  archived: 'archivé, ne donne aucun accès',
  hiddenKept: (count) => `Accès conservé pour ${count} ${count === 1 ? 'groupe' : 'groupes'}`,
  hiddenRemoved: (count) => `Accès retiré pour ${count} ${count === 1 ? 'groupe' : 'groupes'}`,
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
  shortLinks: 'Liens courts vers eux',
  restoresNothing: 'La restauration n’ouvre ce document à personne d’autre que son propriétaire.',
  restoredGroups: 'Accès par groupe',
  restorePower:
    'Il vous manque un pouvoir pour une partie de ces accès dans le contexte du document. La restauration sera refusée.',
  restoreGroups:
    'Vous ne pouvez pas ouvrir les documents de ce contexte à des groupes externes : si l’un de ses groupes est externe et actif, la restauration sera refusée.',
  restoreUnbound: 'Ce document n’a pas de contexte : aucun de ces accès ne peut être rétabli.',
  unavailable: {
    ceiling_route: 'Indisponible pour un service',
    power_missing: 'Indisponible : vous ne pouvez pas ouvrir à des groupes externes',
    target_not_eligible: 'Indisponible pour ce document',
  },
  findLead: 'Groupes que l’application vous permet de voir. En choisir un ne change encore rien.',
}

export function contextualAccessLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
