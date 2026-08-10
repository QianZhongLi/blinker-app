import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';
import { InterfaceGeneratorPage } from './interface-generator';
import { InterfaceGeneratorSharedModule } from './interface-generator.shared.module';

const routes: Routes = [{ path: '', component: InterfaceGeneratorPage }];

@NgModule({
  imports: [
    InterfaceGeneratorSharedModule,
    RouterModule.forChild(routes)
  ]
})
export class InterfaceGeneratorPageModule { }
