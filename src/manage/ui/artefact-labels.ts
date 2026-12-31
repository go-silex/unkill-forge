import type { Config } from '../../config'
import type { CatalogueAccess } from '../../core/catalogue'
import type { AdminTranslate, Locale } from '../../i18n'
import { inheritedLabels } from './inherited-labels'

const en = {
  readingRoom: 'Reading room',
  roomLoading: 'Loading document…',
  roomReady: 'Document ready',
  roomPanel: 'Comments',
  roomHome: 'Home',
  roomBack: 'Back',
  roomComment: 'Comment',
  roomShare: 'Share',
  roomFullscreen: 'Full screen',
  roomClose: 'Close',
  roomDirect: 'Open the document',
  roomDetails: 'Details',
  roomUnavailable: 'The document is taking longer than expected to load.',
  roomRetry: 'Try again',
  roomEmpty: 'No comments yet.',
  internal: 'Internal',
  groups: 'Groups',
  groupGrants: 'Group grants',
  noGroupGrants: 'No group grants.',
  groupGrantsHelp: (max: number) =>
    `Edit existing grants or remove their lines. Use reader, editor or manager; for external groups, use reader only. Use the picker to add a group, up to ${max} grants.`,
  groupGrantsExample: 'Example:',
  browseGroups: 'Find group slugs and affiliations',
  addGroup: 'Add a group',
  chooseGroup: 'Choose a group',
  groupLevel: 'Group access level',
  archivedGrant: 'Archived · no active access',
  removeArchived: 'Remove an archived grant',
  keepArchived: 'Keep archived grants',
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
  visibilityHelp:
    'Anyone can read public artefacts. For internal members, group grants can add to internal access.',
  revokeAll: 'Revoke all',
  revokeAllTitle: 'Revoke all active share links?',
  revokeAllBody: (count: number) =>
    `${count} active ${count === 1 ? 'share link will' : 'share links will'} stop working. The artefact’s audience will not change.`,
  revokeCountChanged: (count: number) =>
    `No links were revoked. Active share links: ${count}. Review the links and confirm again.`,
  revokedAll: 'All active share links revoked.',
}

const fr: typeof en = {
  readingRoom: 'Salle de lecture',
  roomLoading: 'Chargement du document…',
  roomReady: 'Document prêt',
  roomPanel: 'Commentaires',
  roomHome: 'Accueil',
  roomBack: 'Retour',
  roomComment: 'Commenter',
  roomShare: 'Partager',
  roomFullscreen: 'Plein écran',
  roomClose: 'Fermer',
  roomDirect: 'Ouvrir le document',
  roomDetails: 'Détails',
  roomUnavailable: 'Le chargement du document prend plus de temps que prévu.',
  roomRetry: 'Réessayer',
  roomEmpty: 'Aucun commentaire pour le moment.',
  internal: 'Interne',
  groups: 'Groupes',
  groupGrants: 'Accès par groupe',
  noGroupGrants: 'Aucun accès par groupe.',
  groupGrantsHelp: (max) =>
    `Modifiez les accès existants ou supprimez leurs lignes. Utilisez reader (Lecteur), editor (Éditeur) ou manager (Gestionnaire) ; pour les groupes externes, utilisez uniquement reader. Utilisez le sélecteur pour ajouter un groupe, dans la limite de ${max} accès.`,
  groupGrantsExample: 'Exemple :',
  browseGroups: 'Consulter les identifiants et affiliations des groupes',
  addGroup: 'Ajouter un groupe',
  chooseGroup: 'Choisir un groupe',
  groupLevel: 'Niveau d’accès du groupe',
  archivedGrant: 'Archivé · aucun accès actif',
  removeArchived: 'Supprimer un accès archivé',
  keepArchived: 'Conserver les accès archivés',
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
    'Tout le monde peut lire un artefact public. Pour les membres internes, les groupes peuvent donner plus de droits que l’accès interne seul.',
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

export function audienceLabel(
  config: Config,
  t: AdminTranslate,
  scope: CatalogueAccess | 'all',
  // Whether the scope was decided with the document's grants: its page checks them for a Manager only.
  groupsKnown = true,
) {
  // This category holds documents neither public nor granted to a group. Under contract version 3 they are
  // still open to their context, so the label says only that.
  if (scope === 'private' && config.contractVersion === '3')
    return inheritedLabels(config)[groupsKnown ? 'notPublicNoGroups' : 'notPublic']
  return scope === 'internal' || scope === 'groups' ? artefactLabels(config)[scope] : t(scope)
}
