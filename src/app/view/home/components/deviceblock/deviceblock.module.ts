import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { ComponentsModule } from 'src/app/core/components/components.module';
import { Deviceblock } from './deviceblock';

@NgModule({
  imports: [CommonModule, ComponentsModule],
  declarations: [Deviceblock],
  exports: [Deviceblock]
})
export class DeviceblockModule { }
