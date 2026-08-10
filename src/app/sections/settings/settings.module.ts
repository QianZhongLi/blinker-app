import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Routes, RouterModule } from '@angular/router';

import { IonicModule } from '@ionic/angular';

import { SettingsPage } from './settings';
import { ComponentsModule } from 'src/app/core/components/components.module';
import { DirectivesModule } from 'src/app/core/directives/directives.module';
import { TranslateModule } from '@ngx-translate/core';
import { PasteConfigModule } from '../adddevice/paste-config/paste-config.module';
import { HomeBackgroundPickerComponent } from './home-background-picker';

const routes: Routes = [
  {
    path: 'settings',
    component: SettingsPage
  }
];

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    IonicModule,
    RouterModule.forChild(routes),
    ComponentsModule,
    DirectivesModule,
    PasteConfigModule,
    TranslateModule.forChild()
  ],
  declarations: [SettingsPage, HomeBackgroundPickerComponent]
})
export class BlinkerSettingsModule { }
