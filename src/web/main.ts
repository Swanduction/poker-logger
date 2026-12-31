// The page's entry: starts the Angular app (zoneless, the default) on <app-root>, and the
// service worker (public/sw.js) that opens the page when the PC can't be reached.
import { provideBrowserGlobalErrorListeners } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { api } from './api.ts';
import { App } from './app.ts';
import { RESULTS_SOURCE, type ResultsSource } from './results-source.ts';

const server: ResultsSource = { results: api.results, ready: () => true, sheet: () => undefined, opensWithKept: false };

bootstrapApplication(App, {
  providers: [provideBrowserGlobalErrorListeners(), { provide: RESULTS_SOURCE, useValue: server }],
}).catch((err) => console.error(err));

// Without one the app still works while the PC can be reached.
navigator.serviceWorker?.register('sw.js').catch((err) => console.error(err));
