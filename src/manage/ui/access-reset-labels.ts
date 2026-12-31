import type { Locale } from '../../i18n'

const en = {
  title: 'Reset access',
  lead: 'End every session, connection and API token Forge issued to one person on this installation.',
  subject: 'Identifier of the person',
  subjectHint: (application: string, source: string) =>
    `The exact identifier ${source} gives this person, as ${application} knows it. A name or an email address does not select anyone. A person no longer active in the application can be selected too.`,
  find: 'Find this person',
  unknown:
    'Nobody has signed in to this installation with exactly this identifier, so there is nothing to end. Check it in the application.',
  target: 'Selected person',
  name: 'Name recorded by Forge',
  email: 'Email at the last sign-in',
  noEmail: 'None',
  identifier: 'Identifier',
  source: 'Identity source',
  installation: 'Installation',
  lastSignIn: 'Last confirmed sign-in',
  self: 'This is you. Your current session ends as well, and you will have to sign in again.',
  consequencesTitle: 'What this does',
  ends: 'All of this person’s sessions, MCP connections (including their refresh), personal API tokens and prepared uploads stop working together. They stay unusable even if the application reactivates the person.',
  keeps:
    'Their account, roles, groups, documents, who can access them and share links do not change, nor does anyone else’s access.',
  notBan: (application: string) =>
    `This is not a ban: while ${application} admits them, they can sign in again and authorize new connections. To keep someone out, deactivate them there first.`,
  end: 'End all existing access',
  confirmTitle: (name: string) => `End all existing access for “${name}”?`,
  confirmBody: (subject: string) =>
    `Identifier: ${subject}. All their sessions, MCP connections, personal API tokens and prepared uploads end now. This cannot be undone. They can sign in again if the application admits them.`,
  done: (subject: string) => `All existing access has ended for ${subject}.`,
  another: 'Reset another person’s access',
  selfDone: 'All your existing access has ended, including this session. Sign in again to continue.',
  signIn: 'Sign in',
}

const fr: typeof en = {
  title: 'Réinitialiser les accès',
  lead: 'Mettez fin à toutes les sessions, connexions et tous les jetons API que Forge a délivrés à une personne sur cette installation.',
  subject: 'Identifiant de la personne',
  subjectHint: (application, source) =>
    `L’identifiant exact que ${source} donne à cette personne, tel que ${application} le connaît. Un nom ou une adresse e-mail ne sélectionne personne. Une personne qui n’est plus active dans l’application peut aussi être sélectionnée.`,
  find: 'Rechercher cette personne',
  unknown:
    'Personne ne s’est connecté à cette installation avec exactement cet identifiant : il n’y a rien à révoquer. Vérifiez-le dans l’application.',
  target: 'Personne sélectionnée',
  name: 'Nom enregistré par Forge',
  email: 'E-mail à la dernière connexion',
  noEmail: 'Aucun',
  identifier: 'Identifiant',
  source: 'Source d’identité',
  installation: 'Installation',
  lastSignIn: 'Dernière connexion confirmée',
  self: 'Il s’agit de vous. Votre session actuelle prend fin aussi, et vous devrez vous reconnecter.',
  consequencesTitle: 'Conséquences',
  ends: 'Toutes les sessions, les connexions MCP (y compris leur renouvellement), les jetons API personnels et les envois préparés de cette personne cessent de fonctionner ensemble. Ils restent inutilisables même si l’application réactive la personne.',
  keeps:
    'Son compte, ses rôles, ses groupes, ses documents, leurs accès et leurs liens de partage ne changent pas, ni les accès des autres.',
  notBan: (application) =>
    `Ce n’est pas une exclusion : tant que ${application} l’admet, cette personne peut se reconnecter et autoriser de nouvelles connexions. Pour l’exclure, désactivez-la d’abord dans l’application.`,
  end: 'Mettre fin à tous les accès existants',
  confirmTitle: (name) => `Mettre fin à tous les accès existants de « ${name} » ?`,
  confirmBody: (subject) =>
    `Identifiant : ${subject}. Toutes ses sessions, ses connexions MCP, ses jetons API personnels et ses envois préparés prennent fin maintenant. Cette action est irréversible. La personne peut se reconnecter si l’application l’admet.`,
  done: (subject) => `Tous les accès existants de ${subject} ont pris fin.`,
  another: 'Réinitialiser les accès d’une autre personne',
  selfDone:
    'Tous vos accès existants ont pris fin, y compris cette session. Reconnectez-vous pour continuer.',
  signIn: 'Se connecter',
}

export function accessResetLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
