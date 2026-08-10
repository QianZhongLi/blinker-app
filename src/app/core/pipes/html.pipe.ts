import { Pipe, PipeTransform } from '@angular/core';

@Pipe({
  name: 'html'
})
export class HtmlPipe implements PipeTransform {
  transform(style) {
    // Returning a string keeps Angular's normal innerHTML sanitizer active.
    return style;
  }
}
