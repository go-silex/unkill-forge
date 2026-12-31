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
  inside: 'In the team',
  outside: 'Outside the team',
  changeGroups: 'Change group access',
  saveLevel: 'Save team access',
  saveGroups: 'Save group access',
  savePublic: 'Save public access',
  publicAccess: 'Public access',
  publicClosed: 'You cannot make this document public without the External sharing capability.',
  openLink: 'Open as recipient',
  linkStays: 'The link stays the same from one version to the next.',
  linkStaysWithEntry: (file: string) =>
    `The link stays the same from one version to the next, as long as the document opens on ${file}.`,
  copyWithoutScript: 'Without JavaScript, open the link and copy its address.',
  restoreTitle: (number: number) => `Restore version ${number}?`,
  restoreBody:
    'Its content becomes a new version that everyone with access sees. The link stays the same and no version is lost.',
  transferBody: 'The new owner can manage this document. You may lose your own access to it.',
  readers: {
    sentence: (who: string) => `Who can read this document: ${who}.`,
    public: 'Anyone can read this document, without signing in.',
    team: 'everyone in the team',
    owner: 'its owner',
    admins: 'the administrators',
    context: 'the people with a role in its context',
    attachedOwner: 'its owner while attached to its context',
    possibleContext: 'the people with a role in its context, if it has one',
    possibleOwner: 'its owner if they still have access',
    groups: 'the groups on its access list',
    links: 'anyone who has a share link',
  },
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
  keepRestricted: 'Restricted · choose a level to open it',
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
  inside: 'Dans l’équipe',
  outside: 'À l’extérieur',
  changeGroups: 'Modifier l’accès des groupes',
  saveLevel: 'Enregistrer l’accès de l’équipe',
  saveGroups: 'Enregistrer l’accès des groupes',
  savePublic: 'Enregistrer l’accès public',
  publicAccess: 'Accès public',
  publicClosed: 'Vous ne pouvez pas rendre ce document public sans l’autorisation de partage externe.',
  openLink: 'Ouvrir comme le destinataire',
  linkStays: 'Le lien reste le même d’une version à l’autre.',
  linkStaysWithEntry: (file) =>
    `Le lien reste le même d’une version à l’autre, tant que le document s’ouvre sur ${file}.`,
  copyWithoutScript: 'Sans JavaScript, ouvrez le lien et copiez son adresse.',
  restoreTitle: (number) => `Restaurer la version ${number} ?`,
  restoreBody:
    'Son contenu devient une nouvelle version, visible par toutes les personnes qui ont accès. Le lien reste le même et aucune version n’est perdue.',
  transferBody: 'Le nouveau propriétaire pourra gérer ce document. Vous pouvez perdre votre propre accès.',
  readers: {
    sentence: (who) => `Peuvent lire ce document : ${who}.`,
    public: 'Tout le monde peut lire ce document, sans se connecter.',
    team: 'toute l’équipe',
    owner: 'son propriétaire',
    admins: 'les administrateurs',
    context: 'les personnes qui ont un rôle dans son contexte',
    attachedOwner: 'son propriétaire tant qu’il est rattaché à son contexte',
    possibleContext: 'les personnes qui ont un rôle dans son contexte, s’il en a un',
    possibleOwner: 'son propriétaire s’il y a encore accès',
    groups: 'les groupes de sa liste d’accès',
    links: 'toute personne qui a un lien de partage',
  },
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
  keepRestricted: 'Restreint · choisir un niveau pour l’ouvrir',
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
