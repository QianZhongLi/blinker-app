import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';
import { IonicModule } from '@ionic/angular';
import { Home2dPage } from './home-2d';
import { DirectivesModule } from 'src/app/core/directives/directives.module';
import { DeviceblockModule } from 'src/app/view/home/components/deviceblock/deviceblock.module';

const routes: Routes = [{ path: '', component: Home2dPage }];

@NgModule({
  imports: [CommonModule, IonicModule, DirectivesModule, DeviceblockModule, RouterModule.forChild(routes)],
  declarations: [Home2dPage]
})
export class Home2dModule { }
