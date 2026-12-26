// The page's frame: the header, the "Made-up data" mark and what to do when loading
// fails. What the results look like is each component's own.
import { Component, inject } from '@angular/core';
import { Results } from './results.ts';
import { SessionList } from './session-list.ts';

@Component({
  selector: 'app-root',
  imports: [SessionList],
  template: `
    <header class="page-header">
      <h1>Poker Logger</h1>
      @if (results.madeUp()) {
        <p class="made-up">Made-up data</p>
      }
    </header>
    <main>
      @if (results.error(); as error) {
        <div class="load-error" role="alert">
          <p>Your results could not be loaded. {{ error }}</p>
          <button type="button" (click)="results.load()" [disabled]="results.loading()">Try again</button>
        </div>
      }
      @if (results.answer(); as answer) {
        <session-list [sessions]="answer.sessions" />
      } @else if (results.loading()) {
        <p class="muted" role="status">Loading…</p>
      }
    </main>
  `,
})
export class App {
  protected readonly results = inject(Results);

  constructor() {
    void this.results.load();
  }
}
