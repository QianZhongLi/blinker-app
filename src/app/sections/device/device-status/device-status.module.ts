import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule, Routes } from '@angular/router';
import { IonicModule } from '@ionic/angular';
import { LayouterGuard } from 'src/app/device/layouter2/layouter.guard';
import { DeviceStatusPage } from './device-status';

const routes: Routes = [
  { path: '', component: DeviceStatusPage, canDeactivate: [LayouterGuard] }
];

@NgModule({
  imports: [CommonModule, FormsModule, IonicModule, RouterModule.forChild(routes)],
  declarations: [DeviceStatusPage]
})
export class DeviceStatusPageModule { }
