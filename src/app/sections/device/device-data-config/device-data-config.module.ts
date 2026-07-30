import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Routes, RouterModule } from '@angular/router';
import { IonicModule } from '@ionic/angular';
import { FormsModule } from '@angular/forms';
import { DeviceDataConfigPage } from './device-data-config';
import { DirectivesModule } from 'src/app/core/directives/directives.module';
import { LayouterGuard } from 'src/app/device/layouter2/layouter.guard';

const routes: Routes = [
  { path: '', component: DeviceDataConfigPage, canDeactivate: [LayouterGuard] }
];

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    IonicModule,
    DirectivesModule,
    RouterModule.forChild(routes)
  ],
  declarations: [
    DeviceDataConfigPage,
  ]
})
export class DeviceDataConfigPageModule { }
