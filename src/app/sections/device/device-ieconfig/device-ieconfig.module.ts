import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Routes, RouterModule } from '@angular/router';
import { IonicModule } from '@ionic/angular';
import { DeviceIeconfigPage } from './device-ieconfig';
import { DirectivesModule } from 'src/app/core/directives/directives.module';
import { IeconfigModule } from 'src/app/device/layouter2/ieconfig/ieconfig.module';
import { LayouterGuard } from 'src/app/device/layouter2/layouter.guard';
import { InterfaceGeneratorSharedModule } from '../interface-generator/interface-generator.shared.module';

const routes: Routes = [
  { path: "", component: DeviceIeconfigPage, canDeactivate: [LayouterGuard] }
];

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    IonicModule,
    IeconfigModule,
    InterfaceGeneratorSharedModule,
    DirectivesModule,
    RouterModule.forChild(routes)
  ],
  declarations: [
    DeviceIeconfigPage,
  ]
})
export class DeviceIeconfigPageModule { }
