// A date the player types: `<input type="date" [(typedDate)]="from" />`, where `from` is a
// signal holding a real date, or '' while what is typed isn't one.
//
// A plain [value] binding won't do: typing over a date passes through ones that don't
// exist (31 November), which the browser reports as '', and writing that back wipes what
// is being typed. So the field is written to only when the signal is changed elsewhere.
import { Directive, effect, ElementRef, inject, model } from '@angular/core';
import type { CalendarDate } from '../sheet/index.ts';
import { isCalendarDate } from '../sheet/rows.ts';

@Directive({
  selector: 'input[type=date][typedDate]',
  host: { '(input)': 'report()' },
})
export class DateField {
  readonly typedDate = model.required<CalendarDate | ''>();
  readonly #field = inject<ElementRef<HTMLInputElement>>(ElementRef).nativeElement;
  /** What the field last said it holds. */
  #reported: CalendarDate | '' = '';

  constructor() {
    effect(() => {
      const date = this.typedDate();
      if (date === this.#reported) return;
      this.#reported = date;
      this.#field.value = date;
    });
  }

  protected report(): void {
    const { value } = this.#field;
    this.#reported = isCalendarDate(value) ? value : ''; // the browser lets a year have six digits
    this.typedDate.set(this.#reported);
  }
}
