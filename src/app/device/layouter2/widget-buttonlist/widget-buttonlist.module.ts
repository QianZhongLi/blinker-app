import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';

import { IonicModule } from '@ionic/angular';

import { widgetButtonListComponent } from './widget-buttonlist';
import { WidgetsModule } from '../widgets/widgets.module';
import { DirectivesModule } from 'src/app/core/directives/directives.module';

@NgModule({
  imports: [
    CommonModule,
    IonicModule,
    DirectivesModule,
    WidgetsModule
  ],
  declarations: [widgetButtonListComponent],
  exports: [widgetButtonListComponent]
})
export class widgetButtonListModule { }
