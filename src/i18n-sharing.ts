// Explains the decisions of restricted external sharing (ADR-0003). `src/core/external-sharing.ts`
// makes them; this copy never decides.
export const enSharing = {
  title: 'External sharing',
  stillAllowed:
    'You can still edit and publish within your access. Managers can also change internal access, reduce or revoke external access, and copy or forward active share links.',
  held: 'External sharing is restricted, and you have the External sharing capability: you can open new external access to artefacts you manage.',
  missing:
    'External sharing is restricted. Without the External sharing capability, you can’t make an artefact public, add an external group, create a share link or point a short link at one.',
  reach: 'A new revision reaches everyone who already has access, including through active share links.',
  missingLink: 'Creating a share link needs the External sharing capability, which you don’t have.',
  missingShortLink:
    'Pointing a short link at a share link needs the External sharing capability, which you don’t have. Other targets don’t need it.',
  refused:
    'This would open new external access, which needs the External sharing capability. Nothing was changed.',
  unavailable:
    'Forge couldn’t confirm your access because the service that provides it is unavailable. This is not a refusal. Nothing was changed; try again shortly.',
  unrestricted:
    'External sharing is not restricted on this instance. Managers can open external access to the artefacts they manage.',
  noGroup:
    'External sharing is restricted, but no designated group exists: nobody can open new external access. The instance operator designates the group in the deployment settings.',
  archived:
    'External sharing is restricted, but the designated group is archived: nobody can open new external access.',
  notInternal:
    'External sharing is restricted, but the designated group is not internal: nobody can open new external access.',
  active: (holders: number) =>
    `External sharing is restricted to the designated group. ${holders === 0 ? 'Nobody' : holders === 1 ? '1 person' : `${holders} people`} can open new external access now.`,
  groupLabel: 'Designated group:',
  designated:
    'This is the designated External sharing group. Its active internal members can open new external access to artefacts they manage. Owners and admins need to be members too.',
  designatedChange:
    'Adding or removing someone applies from their next action. Existing access, links and ownership stay unchanged.',
  deleteBody: 'Nobody will be able to open new external access. Existing access and links stay unchanged.',
  removeBody:
    'They will no longer be able to open new external access, from their next action. Existing access and links stay unchanged.',
}

export const frSharing: typeof enSharing = {
  title: 'Partage externe',
  stillAllowed:
    'Vous pouvez toujours modifier et publier selon vos droits. Les Gestionnaires peuvent aussi changer l’accès interne, réduire ou révoquer l’accès externe, et copier ou transmettre les liens de partage actifs.',
  held: 'Le partage externe est restreint et vous avez l’autorisation de partage externe : vous pouvez ouvrir de nouveaux accès externes aux artefacts que vous gérez.',
  missing:
    'Le partage externe est restreint. Sans l’autorisation de partage externe, vous ne pouvez pas rendre un artefact public, ajouter un groupe externe, créer un lien de partage ni faire pointer un lien court vers un lien de partage.',
  reach:
    'Une nouvelle version est visible par toutes les personnes qui ont déjà accès, y compris par un lien de partage actif.',
  missingLink: 'Créer un lien de partage nécessite l’autorisation de partage externe, que vous n’avez pas.',
  missingShortLink:
    'Faire pointer un lien court vers un lien de partage nécessite l’autorisation de partage externe, que vous n’avez pas. Les autres cibles ne la demandent pas.',
  refused:
    'Cette action ouvrirait un nouvel accès externe, ce qui nécessite l’autorisation de partage externe. Rien n’a été modifié.',
  unavailable:
    'Forge n’a pas pu confirmer vos droits, car le service qui les fournit est indisponible. Ce n’est pas un refus. Rien n’a été modifié ; réessayez dans un instant.',
  unrestricted:
    'Le partage externe n’est pas restreint sur cette instance. Les Gestionnaires peuvent ouvrir un accès externe aux artefacts qu’ils gèrent.',
  noGroup:
    'Le partage externe est restreint, mais aucun groupe désigné n’existe : personne ne peut ouvrir de nouvel accès externe. L’opérateur de l’instance désigne le groupe dans les réglages de déploiement.',
  archived:
    'Le partage externe est restreint, mais le groupe désigné est archivé : personne ne peut ouvrir de nouvel accès externe.',
  notInternal:
    'Le partage externe est restreint, mais le groupe désigné n’est pas interne : personne ne peut ouvrir de nouvel accès externe.',
  active: (holders) =>
    `Le partage externe est réservé au groupe désigné. ${holders === 0 ? 'Personne ne peut' : holders === 1 ? '1 personne peut' : `${holders} personnes peuvent`} actuellement ouvrir de nouveaux accès externes.`,
  groupLabel: 'Groupe désigné :',
  designated:
    'Ce groupe est le groupe désigné pour le partage externe. Ses membres internes actifs peuvent ouvrir de nouveaux accès externes aux artefacts qu’ils gèrent. Les propriétaires et les administrateurs doivent aussi en être membres.',
  designatedChange:
    'Un ajout ou un retrait s’applique dès la prochaine action de la personne. Les accès, les liens et les propriétaires existants ne changent pas.',
  deleteBody:
    'Plus personne ne pourra ouvrir de nouvel accès externe. Les accès et les liens existants ne changent pas.',
  removeBody:
    'Cette personne ne pourra plus ouvrir de nouvel accès externe, dès sa prochaine action. Les accès et les liens existants ne changent pas.',
}

// A decision explained in both languages, for a client that answers in its user's own.
export function sharingExplanation(decision: 'refused' | 'unavailable') {
  const explain = (t: typeof enSharing) =>
    decision === 'refused' ? `${t.refused} ${t.stillAllowed}` : t.unavailable
  return { en: explain(enSharing), fr: explain(frSharing) }
}
