// The entry of the published page, which has no server (`pnpm build:live`): starts the Angular
// app on <app-root> over the player's own sheet, and the service worker (public/sw.js) that
// opens the page without a connection. main.ts is the entry of the page with a server.
import { provideBrowserGlobalErrorListeners } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { LiveApp } from './live-app.ts';
import { RESULTS_SOURCE } from './results-source.ts';
import { SheetResults } from './sheet-results.ts';

bootstrapApplication(LiveApp, {
  providers: [provideBrowserGlobalErrorListeners(), { provide: RESULTS_SOURCE, useExisting: SheetResults }],
}).catch((err) => console.error(err));

navigator.serviceWorker?.register('sw.js').catch((err) => console.error(err));
