import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { IonicModule } from '@ionic/angular';
import { DirectivesModule } from 'src/app/core/directives/directives.module';
import { WidgetsModule } from 'src/app/device/layouter2/widgets/widgets.module';
import { InterfaceGeneratorPage } from './interface-generator';

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    IonicModule,
    DirectivesModule,
    WidgetsModule
  ],
  declarations: [InterfaceGeneratorPage],
  exports: [InterfaceGeneratorPage]
})
export class InterfaceGeneratorSharedModule { }
