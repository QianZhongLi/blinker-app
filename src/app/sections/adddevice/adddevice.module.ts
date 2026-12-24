import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Routes, RouterModule } from '@angular/router';

import { IonicModule } from '@ionic/angular';

import { AddDevicePage } from './adddevice';
import { AdddeviceService } from './adddevice.service';
import { ComponentsModule } from 'src/app/core/components/components.module';
import { DirectivesModule } from 'src/app/core/directives/directives.module';
import { TranslateModule } from '@ngx-translate/core';
import { PasteConfigModule } from './paste-config/paste-config.module';
import { DemoProvisioningGuard } from 'src/app/core/guard/demo-provisioning.guard';

const routes: Routes = [
  {
    path: 'adddevice',
    canActivate: [DemoProvisioningGuard],
    canActivateChild: [DemoProvisioningGuard],
    children: [
      { path: '', component: AddDevicePage, },
      { path: 'qrscanner', loadChildren: () => import('./qrscanner/qrscanner.module').then(m => m.QrscannerPageModule) },
      { path: ':deviceType', loadChildren: () => import('./guide/guide.module').then(m => m.GuidePageModule) },
      { path: ':deviceType/bleConfig', loadChildren: () => import('./bwconfig/bwconfig.module').then(m => m.BwconfigPageModule) },
      { path: ':deviceType/apConfig', loadChildren: () => import('./apconfig/apconfig.module').then(m => m.ApconfigPageModule) },
      { path: ':deviceType/KeyConfig', loadChildren: () => import('./mqttkey/mqttkey.module').then(m => m.MqttkeyPageModule) },
    ]
  }
];

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    IonicModule,
    ComponentsModule,
    DirectivesModule,
    PasteConfigModule,
    RouterModule.forChild(routes),
    TranslateModule.forChild()
  ],
  providers: [AdddeviceService],
  declarations: [AddDevicePage]
})
export class BlinkerAddDeviceModule { }
