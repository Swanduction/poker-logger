// A labelled text field for a number, with what is wrong with it underneath.
import { Component, input, model } from '@angular/core';

@Component({
  selector: 'typed-field',
  template: `
    <label>
      {{ label() }}
      <input
        type="text"
        inputmode="decimal"
        autocomplete="off"
        [value]="typed()"
        (input)="typed.set($any($event.target).value)"
        [attr.aria-invalid]="fault() ? true : null"
        [attr.aria-describedby]="fault() ? name() + '-fault' : null"
      />
    </label>
    @if (fault(); as fault) {
      <p class="fault" [id]="name() + '-fault'">{{ fault }}</p>
    }
  `,
})
export class TypedField {
  readonly name = input.required<string>();
  readonly label = input.required<string>();
  readonly typed = model.required<string>();
  readonly fault = input<string | null>(null);
}
