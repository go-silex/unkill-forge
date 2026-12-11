import type { Locale } from '../../i18n'

// Placeholders in braces are filled by the console script.
const en = {
  present: 'Present',
  console: 'Presenter console',
  audience: 'Audience window',
  backToRoom: 'Back to the reading room',
  openAudience: 'Open audience window',
  audienceHint: 'Move it to the shared screen, then use your browser’s full-screen mode.',
  previous: 'Previous',
  next: 'Next',
  current: 'Current slide',
  upcoming: 'Next slide',
  clock: 'Clock',
  timer: 'Timer',
  reset: 'Reset timer',
  slide: 'Slide {index} of {total}',
  section: 'Section {index} of {total}',
  unknown: 'No current slide yet',
  targetUnavailable: 'Position {index} is not available in this preview.',
  followed: 'Use the deck’s own controls in each window. Forge cannot navigate this deck.',
  waiting: 'No audience window',
  linked: 'Audience window connected',
  lost: 'Link to the audience window lost',
  audienceLost: 'Link to the presenter console lost',
  slideNotes: 'Slide notes',
  globalNotes: 'Notes',
  loadingNotes: 'Loading notes…',
  noSlideNotes: 'No notes for this slide.',
  noGlobalNotes: 'No general notes.',
  unavailable: 'Notes are unavailable.',
  mismatch: 'Slides and notes differ: {slides} slides, {notes} slide notes.',
  revisionMismatch:
    'The previews show revision {preview} and the audience window shows revision {audience}. Slide notes return when the revisions match.',
}

const fr: typeof en = {
  present: 'Présenter',
  console: 'Console de présentation',
  audience: 'Fenêtre audience',
  backToRoom: 'Retour à la salle de lecture',
  openAudience: 'Ouvrir la fenêtre audience',
  audienceHint: 'Placez-la sur l’écran partagé, puis passez votre navigateur en plein écran.',
  previous: 'Précédente',
  next: 'Suivante',
  current: 'Slide actuelle',
  upcoming: 'Slide suivante',
  clock: 'Heure',
  timer: 'Minuteur',
  reset: 'Remettre le minuteur à zéro',
  slide: 'Slide {index} sur {total}',
  section: 'Section {index} sur {total}',
  unknown: 'Pas encore de slide actuelle',
  targetUnavailable: 'La position {index} n’est pas disponible dans cet aperçu.',
  followed: 'Utilisez les commandes du document dans chaque fenêtre. Forge ne peut pas piloter ce document.',
  waiting: 'Aucune fenêtre audience',
  linked: 'Fenêtre audience connectée',
  lost: 'Lien avec la fenêtre audience perdu',
  audienceLost: 'Lien avec la console de présentation perdu',
  slideNotes: 'Notes de la slide',
  globalNotes: 'Notes',
  loadingNotes: 'Chargement des notes…',
  noSlideNotes: 'Aucune note pour cette slide.',
  noGlobalNotes: 'Aucune note générale.',
  unavailable: 'Notes indisponibles.',
  mismatch: 'Les slides et les notes diffèrent : {slides} slides, {notes} notes de slide.',
  revisionMismatch:
    'Les aperçus montrent la révision {preview} et la fenêtre audience la révision {audience}. Les notes de slide réapparaissent quand les révisions concordent.',
}

export function presenterLabels({ locale }: { locale: Locale }) {
  return locale === 'fr' ? fr : en
}
