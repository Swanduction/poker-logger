// The page's views, and the one an address opens.

/** First screen first. Those that follow the Period show the picker. */
export const VIEWS = [
  { id: 'figures', label: 'Figures', followsPeriod: true },
  { id: 'trends', label: 'Trends', followsPeriod: true },
  { id: 'months', label: 'Months', followsPeriod: true },
  { id: 'sessions', label: 'Sessions', followsPeriod: false },
  { id: 'transfers', label: 'Transfers', followsPeriod: false },
] as const;

export type View = (typeof VIEWS)[number];

/** The view with this ID; the first screen for any other. */
export const viewOf = (id: string): View => VIEWS.find((view) => view.id === id) ?? VIEWS[0];
