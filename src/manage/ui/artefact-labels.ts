import type { Config } from '../../config'
import type { CatalogueAccess } from '../../core/catalogue'
import type { AdminTranslate, Locale } from '../../i18n'
import { contextRankLabels } from './context-rank-labels'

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
  groupGrants: 'Group access',
  noGroupGrants: 'No group has access.',
  groupGrantsHelp: (max: number) =>
    `Change a group’s access or remove its line. Use reader, editor or manager; for external groups, use reader only. Use the picker to add a group, up to ${max} groups.`,
  groupGrantsExample: 'Example:',
  browseGroups: 'Find group slugs and affiliations',
  addGroup: 'Add a group',
  chooseGroup: 'Choose a group',
  groupLevel: 'Group access level',
  archivedGrant: 'Archived · no active access',
  removeArchived: 'Remove an archived group’s access',
  keepArchived: 'Keep archived groups’ access',
  internalAccess: 'Internal access',
  keepRestricted: 'Restricted · no change',
  accessLevel: 'Your access',
  levels: { none: 'None', reader: 'Reader', editor: 'Editor', manager: 'Manager' },
  owner: 'Owner',
  inactive: 'Inactive',
  inactiveOwners: 'Inactive owners',
  inactiveOwnersHelp:
    'These live documents have an inactive owner. Who can access them stays the same until someone changes it.',
  transfer: 'Transfer ownership',
  newOwner: 'New owner',
  searchOwners: 'Find an active internal member',
  pickOwner: 'Choose a member',
  noOwners: 'No eligible members found.',
  ownershipTransferred: 'Ownership transferred.',
  visibilityHelp:
    'Anyone can read public documents. For internal members, groups can add to internal access.',
  revokeAll: 'Disable all links',
  revokeAllTitle: 'Disable all active share links?',
  revokeAllBody: (count: number) =>
    `${count} active ${count === 1 ? 'share link will' : 'share links will'} stop working. Everyone else keeps their access.`,
  revokeCountChanged: (count: number) =>
    `No links were disabled. Active share links: ${count}. Review the links and confirm again.`,
  revokedAll: 'All active share links disabled.',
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
  noGroupGrants: 'Aucun groupe n’a accès.',
  groupGrantsHelp: (max) =>
    `Modifiez l’accès d’un groupe ou supprimez sa ligne. Utilisez reader (Lecteur), editor (Éditeur) ou manager (Gestionnaire) ; pour les groupes externes, utilisez uniquement reader. Utilisez le sélecteur pour ajouter un groupe, dans la limite de ${max} groupes.`,
  groupGrantsExample: 'Exemple :',
  browseGroups: 'Consulter les identifiants et affiliations des groupes',
  addGroup: 'Ajouter un groupe',
  chooseGroup: 'Choisir un groupe',
  groupLevel: 'Niveau d’accès du groupe',
  archivedGrant: 'Archivé · aucun accès actif',
  removeArchived: 'Retirer l’accès d’un groupe archivé',
  keepArchived: 'Conserver l’accès des groupes archivés',
  internalAccess: 'Accès interne',
  keepRestricted: 'Restreint · ne pas changer',
  accessLevel: 'Votre accès',
  levels: { none: 'Aucun', reader: 'Lecteur', editor: 'Éditeur', manager: 'Gestionnaire' },
  owner: 'Propriétaire',
  inactive: 'Inactif',
  inactiveOwners: 'Propriétaires inactifs',
  inactiveOwnersHelp:
    'Ces documents actifs ont un propriétaire inactif. Les accès à ces documents restent les mêmes tant que personne ne les modifie.',
  transfer: 'Transférer la propriété',
  newOwner: 'Nouveau propriétaire',
  searchOwners: 'Rechercher un membre interne actif',
  pickOwner: 'Choisir un membre',
  noOwners: 'Aucun membre admissible trouvé.',
  ownershipTransferred: 'Propriété transférée.',
  visibilityHelp:
    'Tout le monde peut lire un document public. Pour les membres internes, les groupes peuvent donner plus de droits que l’accès interne seul.',
  revokeAll: 'Désactiver tous les liens',
  revokeAllTitle: 'Désactiver tous les liens de partage actifs ?',
  revokeAllBody: (count) =>
    `${count} ${count === 1 ? 'lien de partage actif cessera' : 'liens de partage actifs cesseront'} de fonctionner. Les autres accès ne changent pas.`,
  revokeCountChanged: (count) =>
    `Aucun lien n’a été désactivé. Liens de partage actifs : ${count}. Vérifiez les liens et confirmez à nouveau.`,
  revokedAll: 'Tous les liens de partage actifs ont été désactivés.',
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
  // This category holds documents neither public nor granted to a group. In delegated mode they are
  // still open to their context, so the label says only that.
  if (scope === 'private' && config.authority.mode === 'delegated')
    return contextRankLabels(config)[groupsKnown ? 'notPublicNoGroups' : 'notPublic']
  return scope === 'internal' || scope === 'groups' ? artefactLabels(config)[scope] : t(scope)
}
