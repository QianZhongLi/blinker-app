import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';
import { IonicModule } from '@ionic/angular';
import { Home2dPage } from './home-2d';

const routes: Routes = [{ path: '', component: Home2dPage }];

@NgModule({
  imports: [CommonModule, IonicModule, RouterModule.forChild(routes)],
  declarations: [Home2dPage]
})
export class Home2dModule { }
