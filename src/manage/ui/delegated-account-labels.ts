import type { Locale } from '../../i18n'

const en = {
  access: 'Your access',
  connections: 'Your connections',
  accessLead: (application: string) =>
    `What ${application} said about you when this page opened. Forge asks again for every action and keeps no copy.`,
  identity: 'Identity',
  affiliation: 'Affiliation',
  administration: 'Administration',
  global: 'Global administrator',
  noAdministration: 'None',
  scoped: 'Administrator of these groups:',
  scopedNote:
    'You manage these groups in the application. This gives you no access to their artefacts in Forge.',
  groups: 'Your groups',
  noGroups: 'No groups.',
  archived: 'Inactive',
  hidden: (count: number) =>
    `${count} ${count === 1 ? 'group' : 'groups'} the application does not let you see.`,
  more: (count: number) => `${count} more not shown here. The application has the full list.`,
  sharingHeld: 'Yes. You can open new external access to artefacts you manage.',
  sharingMissing: 'No. You can’t open new external access.',
  sharingFree: 'Not restricted on this instance, whatever the application decides for you.',
  sharingNote: 'The application decides this for each person. No group is chosen for it in Forge.',
  changeTitle: 'To change any of this',
  change: (application: string) =>
    `Your identity, groups, administration and External sharing are managed in ${application}. Contact its administrators; a change applies from your next action in Forge. Access to an artefact is managed in Forge, on that artefact’s page.`,
  connectionsLead:
    'Authorizations you gave to clients in the browser. A client acts for you with your current rights, checked at each use. Revoking one changes none of your rights.',
  tokensHint: 'API tokens you copied into a client yourself are listed separately:',
  noConnections: 'No recorded authorization to show.',
  delay:
    'A new authorization may not appear at once, and can be revoked here only once it does. If one is missing, reload this page later.',
  client: 'Client',
  destination: 'Destination',
  connected: 'Authorized',
  ends: 'Ends at the latest',
  recorded: 'Recorded authorization. It may already have ended.',
  unfinished: 'The client has not finished connecting',
  domain: 'Identified by its domain',
  claimed: 'Unverified name',
  revoke: 'Revoke connection',
  revokeTitle: (client: string) => `Revoke the connection of “${client}”?`,
  authorizedOn: (date: string) => `Authorized on ${date}.`,
  revokeBody:
    'If this authorization still works, the client loses access on its next request. Your other connections, your API tokens and your rights do not change.',
  revoked: 'Connection revoked.',
  howTitle: 'Refresh, reconnect, replace',
  refresh:
    'Refresh: a client renews its access by itself. It stays the same connection, for seven days at most; then the client asks you to authorize it again.',
  reconsent:
    'Reconnect: authorizing a client again adds a connection and does not end the earlier one. The time you authorized each one tells them apart: revoke the one you no longer use.',
  signedOut:
    'Forge cannot tell here whether a listed authorization still works. If your identity provider signs you out, those given in that session stop working but can stay listed until their end date. You can revoke them all the same.',
  replacement:
    'An API token does not refresh. To replace one, create a new token, put it in the client, then revoke the old one. A token acts with your current rights and gives you none.',
  connectionsHint: 'Clients you authorized in the browser are listed separately:',
  consentLead: 'The client will act on your behalf with the rights the application gives you at each use.',
  consentNote:
    'Only authorize applications you launched yourself. You can revoke this connection under Your connections once it appears there.',
  copyRefused:
    'This link is not available to you: it may have ended, or your access may have changed. This is a refusal, not an outage: trying again will not change it.',
  denied:
    'You do not have permission to do this. This is a refusal, not an outage: trying again will not change it. The application manages your rights; contact its administrators if you need this.',
}

const fr: typeof en = {
  access: 'Vos droits',
  connections: 'Vos connexions',
  accessLead: (application) =>
    `Ce que ${application} a indiqué à votre sujet à l’ouverture de cette page. Forge redemande à chaque action et n’en garde aucune copie.`,
  identity: 'Identité',
  affiliation: 'Affiliation',
  administration: 'Administration',
  global: 'Administrateur global',
  noAdministration: 'Aucune',
  scoped: 'Administrateur de ces groupes :',
  scopedNote:
    'Vous gérez ces groupes dans l’application. Cela ne vous donne aucun accès à leurs artefacts dans Forge.',
  groups: 'Vos groupes',
  noGroups: 'Aucun groupe.',
  archived: 'Inactif',
  hidden: (count) =>
    `${count} ${count === 1 ? 'groupe' : 'groupes'} que l’application ne vous permet pas de voir.`,
  more: (count) =>
    `${count} de plus, non ${count === 1 ? 'affiché' : 'affichés'} ici. La liste complète est dans l’application.`,
  sharingHeld: 'Oui. Vous pouvez ouvrir de nouveaux accès externes aux artefacts que vous gérez.',
  sharingMissing: 'Non. Vous ne pouvez pas ouvrir de nouvel accès externe.',
  sharingFree: 'Non restreint sur cette instance, quelle que soit la décision de l’application pour vous.',
  sharingNote:
    'L’application en décide pour chaque personne. Aucun groupe n’est choisi pour cela dans Forge.',
  changeTitle: 'Pour modifier ces informations',
  change: (application) =>
    `Votre identité, vos groupes, votre administration et le partage externe se gèrent dans ${application}. Contactez ses administrateurs ; un changement s’applique dès votre prochaine action dans Forge. L’accès à un artefact se gère dans Forge, sur la page de cet artefact.`,
  connectionsLead:
    'Autorisations que vous avez données à des clients dans le navigateur. Un client agit pour vous avec vos droits du moment, vérifiés à chaque utilisation. En révoquer une ne change aucun de vos droits.',
  tokensHint: 'Les jetons API que vous avez copiés vous-même dans un client sont listés à part :',
  noConnections: 'Aucune autorisation enregistrée à afficher.',
  delay:
    'Une nouvelle autorisation peut ne pas apparaître tout de suite, et ne peut être révoquée ici qu’une fois affichée. S’il en manque une, rechargez cette page plus tard.',
  client: 'Client',
  destination: 'Destination',
  connected: 'Autorisé',
  ends: 'Fin au plus tard',
  recorded: 'Autorisation enregistrée. Elle a peut-être déjà pris fin.',
  unfinished: 'Le client n’a pas terminé sa connexion',
  domain: 'Identifié par son domaine',
  claimed: 'Nom non vérifié',
  revoke: 'Révoquer la connexion',
  revokeTitle: (client) => `Révoquer la connexion de « ${client} » ?`,
  authorizedOn: (date) => `Autorisée le ${date}.`,
  revokeBody:
    'Si cette autorisation fonctionne encore, le client perd l’accès dès sa prochaine requête. Vos autres connexions, vos jetons API et vos droits ne changent pas.',
  revoked: 'Connexion révoquée.',
  howTitle: 'Renouveler, reconnecter, remplacer',
  refresh:
    'Renouvellement : un client renouvelle lui-même son accès. La connexion reste la même, pendant sept jours au plus ; le client vous demande ensuite de l’autoriser à nouveau.',
  reconsent:
    'Reconnexion : autoriser à nouveau un client ajoute une connexion et ne met pas fin à la précédente. L’heure de chaque autorisation permet de les distinguer : révoquez celle que vous n’utilisez plus.',
  signedOut:
    'Forge ne peut pas savoir ici si une autorisation listée fonctionne encore. Si votre fournisseur d’identité vous déconnecte, celles données dans cette session cessent de fonctionner mais peuvent rester listées jusqu’à leur date de fin. Vous pouvez tout de même les révoquer.',
  replacement:
    'Un jeton API ne se renouvelle pas. Pour en remplacer un, créez un nouveau jeton, placez-le dans le client, puis révoquez l’ancien. Un jeton agit avec vos droits du moment et ne vous en donne aucun.',
  connectionsHint: 'Les clients que vous avez autorisés dans le navigateur sont listés à part :',
  consentLead:
    'Le client agira en votre nom avec les droits que l’application vous donne à chaque utilisation.',
  consentNote:
    'N’autorisez que les applications que vous avez lancées vous-même. Vous pouvez révoquer cette connexion dans Vos connexions une fois qu’elle y apparaît.',
  copyRefused:
    'Ce lien ne vous est pas accessible : il a peut-être pris fin, ou vos accès ont changé. C’est un refus, pas une panne : réessayer n’y changera rien.',
  denied:
    'Vous n’avez pas l’autorisation d’effectuer cette action. C’est un refus, pas une panne : réessayer n’y changera rien. L’application gère vos droits ; contactez ses administrateurs si vous en avez besoin.',
}

export function delegatedAccountLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
