// Explains the decisions of restricted external sharing (ADR-0003). `src/core/external-sharing.ts`
// makes them; this copy never decides.
export const enSharing = {
  title: 'External sharing',
  stillAllowed:
    'You can still edit and publish within your access. Managers can also change internal access, reduce or remove external access, and copy or forward active share links.',
  held: 'External sharing is restricted, and you have the External sharing capability: you can open new external access to documents you manage.',
  missing:
    'External sharing is restricted. Without the External sharing capability, you can’t open new external access: make a document public, add an external group, create a share link, or create or move a short link to one.',
  reach: 'A new revision reaches everyone who already has access, including through active share links.',
  missingLink: 'Creating a share link needs the External sharing capability, which you don’t have.',
  missingShortLink:
    'Pointing a short link at a share link needs the External sharing capability, which you don’t have. Other targets don’t need it.',
  missingRetarget:
    'Moving this short link to another share link needs the External sharing capability, which you don’t have. Keeping its current target or choosing a target that isn’t a share link doesn’t need it.',
  refused:
    'This would open new external access, which needs the External sharing capability. No document, access or link was changed.',
  unavailable:
    'Forge couldn’t confirm your access because the service that provides it is unavailable. This is not a refusal. No document, access or link was changed; try again shortly.',
  unrestricted:
    'External sharing is not restricted on this instance. Managers can open external access to the documents they manage.',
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
    'This is the designated External sharing group. Its active internal members can open new external access to documents they manage. Owners and admins need to be members too.',
  designatedChange:
    'Adding or removing someone applies from their next action. External access that is already open stays open. If documents give this group access, that access is gained or lost with membership.',
  deleteBody:
    'Nobody will be able to open new external access. External access that is already open stays open, but any access documents give to this group ends.',
  removeBody:
    'They will no longer be able to open new external access, from their next action, and will lose any access documents give to this group. External access that is already open stays open.',
  // Delegated mode: why a new route is refused in the context of a document.
  byContext: {
    power_missing:
      'You don’t have the power this new access needs in the document’s context, or no longer have it. This is a refusal, not an outage. No document, access or link was changed. You can still edit, reduce access and disable links within your access.',
    unbound_context:
      'This document has no context, so it cannot be opened to anyone new and its groups cannot change. No document, access or link was changed. You can still edit, reduce visibility or internal access and disable links within your access.',
    ceiling_route:
      'A service never opens new access. No document, access or link was changed. A person who manages the document must do it.',
  },
  internalRequired:
    'Every document here stays open to internal members. Nothing was changed. Choose Reader, Editor or Manager.',
  recipientRefused:
    'A group you chose cannot be added or changed. No document, access or link was changed. Search again to see the groups available for this document.',
}

export const frSharing: typeof enSharing = {
  title: 'Partage externe',
  stillAllowed:
    'Vous pouvez toujours modifier et publier selon vos droits. Les Gestionnaires peuvent aussi changer l’accès interne, réduire ou retirer l’accès externe, et copier ou transmettre les liens de partage actifs.',
  held: 'Le partage externe est restreint et vous avez l’autorisation de partage externe : vous pouvez ouvrir de nouveaux accès externes aux documents que vous gérez.',
  missing:
    'Le partage externe est restreint. Sans l’autorisation de partage externe, vous ne pouvez pas ouvrir de nouvel accès externe : rendre un document public, ajouter un groupe externe, créer un lien de partage, ou créer ou déplacer un lien court vers un lien de partage.',
  reach:
    'Une nouvelle version est visible par toutes les personnes qui ont déjà accès, y compris par un lien de partage actif.',
  missingLink: 'Créer un lien de partage nécessite l’autorisation de partage externe, que vous n’avez pas.',
  missingShortLink:
    'Faire pointer un lien court vers un lien de partage nécessite l’autorisation de partage externe, que vous n’avez pas. Les autres cibles ne la demandent pas.',
  missingRetarget:
    'Déplacer ce lien court vers un autre lien de partage nécessite l’autorisation de partage externe, que vous n’avez pas. Conserver sa cible actuelle ou choisir une cible qui n’est pas un lien de partage ne la demande pas.',
  refused:
    'Cette action ouvrirait un nouvel accès externe, ce qui nécessite l’autorisation de partage externe. Aucun document, accès ou lien n’a été modifié.',
  unavailable:
    'Forge n’a pas pu confirmer vos droits, car le service qui les fournit est indisponible. Ce n’est pas un refus. Aucun document, accès ou lien n’a été modifié ; réessayez dans un instant.',
  unrestricted:
    'Le partage externe n’est pas restreint sur cette instance. Les Gestionnaires peuvent ouvrir un accès externe aux documents qu’ils gèrent.',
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
    'Ce groupe est le groupe désigné pour le partage externe. Ses membres internes actifs peuvent ouvrir de nouveaux accès externes aux documents qu’ils gèrent. Les propriétaires et les administrateurs doivent aussi en être membres.',
  designatedChange:
    'Un ajout ou un retrait s’applique dès la prochaine action de la personne. Les accès externes déjà ouverts le restent. Si des documents donnent accès à ce groupe, cet accès s’obtient et se perd avec l’appartenance au groupe.',
  deleteBody:
    'Plus personne ne pourra ouvrir de nouvel accès externe. Les accès externes déjà ouverts le restent, mais tout accès donné à ce groupe par des documents prend fin.',
  removeBody:
    'Cette personne ne pourra plus ouvrir de nouvel accès externe, dès sa prochaine action, et perdra tout accès donné à ce groupe par des documents. Les accès externes déjà ouverts le restent.',
  byContext: {
    power_missing:
      'Vous n’avez pas, ou plus, le pouvoir que ce nouvel accès demande dans le contexte du document. C’est un refus, pas une panne. Aucun document, accès ou lien n’a été modifié. Vous pouvez toujours modifier, réduire les accès et désactiver les liens selon vos droits.',
    unbound_context:
      'Ce document n’a pas de contexte : il ne peut être ouvert à personne de plus et ses groupes ne peuvent pas changer. Aucun document, accès ou lien n’a été modifié. Vous pouvez toujours modifier, réduire la visibilité ou l’accès interne et désactiver les liens selon vos droits.',
    ceiling_route:
      'Un service n’ouvre jamais de nouvel accès. Aucun document, accès ou lien n’a été modifié. Une personne qui gère le document doit le faire.',
  },
  internalRequired:
    'Ici, chaque document reste ouvert aux membres internes. Rien n’a été modifié. Choisissez Lecteur, Éditeur ou Gestionnaire.',
  recipientRefused:
    'Un groupe choisi ne peut pas être ajouté ou modifié. Aucun document, accès ou lien n’a été modifié. Relancez la recherche pour voir les groupes disponibles pour ce document.',
}

// A decision explained in both languages, for a client that answers in its user's own.
export function sharingExplanation(decision: 'refused' | 'unavailable') {
  const explain = (t: typeof enSharing) =>
    decision === 'refused' ? `${t.refused} ${t.stillAllowed}` : t.unavailable
  return { en: explain(enSharing), fr: explain(frSharing) }
}

export const recipientExplanation = { en: enSharing.recipientRefused, fr: frSharing.recipientRefused }

export const internalRequiredExplanation = {
  en: enSharing.internalRequired,
  fr: frSharing.internalRequired,
}

type OpeningRefusal = keyof typeof enSharing.byContext
export const isOpeningRefusal = (reason: string): reason is OpeningRefusal =>
  Object.hasOwn(enSharing.byContext, reason)
export const openingExplanation = (reason: OpeningRefusal) => ({
  en: enSharing.byContext[reason],
  fr: frSharing.byContext[reason],
})
