// Tells the styles how tall the bar with the Add links is, in --add-bar, so that the page
// leaves room for it at its end whatever the player's text size does to it.
import { DestroyRef, Directive, ElementRef, inject } from '@angular/core';

@Directive({ selector: '.add-links' })
export class AddBar {
  constructor() {
    const bar = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const { style } = document.documentElement;
    const observer = new ResizeObserver(() => style.setProperty('--add-bar', `${bar.getBoundingClientRect().height}px`));
    observer.observe(bar, { box: 'border-box' }); // its padding holds the phone's gesture bar
    inject(DestroyRef).onDestroy(() => {
      observer.disconnect();
      style.removeProperty('--add-bar');
    });
  }
}
