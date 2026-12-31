// What this build knows of the player's Google project, put in by scripts/build-live.ts. They
// are identifiers, not secrets: Google ties each to the app's address.
declare const POKER_LOGGER_GOOGLE: { clientId: string; apiKey: string; projectNumber: string };

export const GOOGLE = POKER_LOGGER_GOOGLE;
