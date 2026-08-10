import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule, Routes } from '@angular/router';
import { IonicModule } from '@ionic/angular';
import { Floorplan3dPage } from './floorplan-3d';

const routes: Routes = [
  {
    path: '',
    component: Floorplan3dPage
  }
];

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    IonicModule,
    RouterModule.forChild(routes)
  ],
  declarations: [Floorplan3dPage]
})
export class Floorplan3dModule { }
