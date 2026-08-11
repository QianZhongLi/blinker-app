import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { StatuabrOverlayPaddingDirective } from './overlay-padding.directive';
import { HorizontalScrollDirective } from './horizontal-scroll.directive';



@NgModule({
  declarations: [StatuabrOverlayPaddingDirective, HorizontalScrollDirective],
  imports: [
    CommonModule
  ],
  exports: [
    StatuabrOverlayPaddingDirective,
    HorizontalScrollDirective
  ]
})
export class DirectivesModule { }
