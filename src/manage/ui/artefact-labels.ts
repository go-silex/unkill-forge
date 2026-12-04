import type { Locale } from '../../i18n'

const en = {
  internal: 'Internal',
  internalAccess: 'Internal access',
  accessLevel: 'Your access',
  levels: { none: 'None', reader: 'Reader', editor: 'Editor', manager: 'Manager' },
  owner: 'Owner',
  inactive: 'Inactive',
  inactiveOwners: 'Inactive owners',
  inactiveOwnersHelp:
    'These live artefacts have an inactive owner. Their audiences stay the same until changed explicitly.',
  transfer: 'Transfer ownership',
  newOwner: 'New owner',
  searchOwners: 'Find an active internal member',
  pickOwner: 'Choose a member',
  noOwners: 'No eligible members found.',
  ownershipTransferred: 'Ownership transferred.',
  visibilityHelp: 'Public artefacts can be read by anyone. Internal access determines what your team can do.',
  emptyShares: 'No active share links.',
  revokeAll: 'Revoke all',
  revokeAllTitle: 'Revoke all active share links?',
  revokeAllBody: (count: number) =>
    `${count} active ${count === 1 ? 'share link will' : 'share links will'} stop working. The artefact’s audience will not change.`,
  revokeCountChanged: (count: number) =>
    `No links were revoked. Active share links: ${count}. Review the links and confirm again.`,
  revokedAll: 'All active share links revoked.',
}

const fr: typeof en = {
  internal: 'Interne',
  internalAccess: 'Accès interne',
  accessLevel: 'Votre accès',
  levels: { none: 'Aucun', reader: 'Lecteur', editor: 'Éditeur', manager: 'Gestionnaire' },
  owner: 'Propriétaire',
  inactive: 'Inactif',
  inactiveOwners: 'Propriétaires inactifs',
  inactiveOwnersHelp:
    'Ces artefacts actifs ont un propriétaire inactif. Leur audience ne change pas sans intervention.',
  transfer: 'Transférer la propriété',
  newOwner: 'Nouveau propriétaire',
  searchOwners: 'Rechercher un membre interne actif',
  pickOwner: 'Choisir un membre',
  noOwners: 'Aucun membre admissible trouvé.',
  ownershipTransferred: 'Propriété transférée.',
  visibilityHelp:
    'Tout le monde peut lire un artefact public. L’accès interne détermine ce que votre équipe peut faire.',
  emptyShares: 'Aucun lien de partage actif.',
  revokeAll: 'Tout révoquer',
  revokeAllTitle: 'Révoquer tous les liens de partage actifs ?',
  revokeAllBody: (count) =>
    `${count} ${count === 1 ? 'lien de partage actif cessera' : 'liens de partage actifs cesseront'} de fonctionner. L’audience de l’artefact ne changera pas.`,
  revokeCountChanged: (count) =>
    `Aucun lien n’a été révoqué. Liens de partage actifs : ${count}. Vérifiez les liens et confirmez à nouveau.`,
  revokedAll: 'Tous les liens de partage actifs ont été révoqués.',
}

export function artefactLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
