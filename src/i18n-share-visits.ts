export const enShareVisits = {
  statistics: 'Statistics',
  back: 'Back to artefact',
  firstVisit: 'First visit',
  lastVisit: 'Last visit',
  none: 'No visits yet.',
  counts: (total: number, nonBot: number) => `Visits: ${total} · Non-bot visits: ${nonBot}`,
}

export const frShareVisits: typeof enShareVisits = {
  statistics: 'Statistiques',
  back: 'Retour à l’artefact',
  firstVisit: 'Première visite',
  lastVisit: 'Dernière visite',
  none: 'Aucune visite pour l’instant.',
  counts: (total: number, nonBot: number) => `Visites : ${total} · Visites hors robots : ${nonBot}`,
}
