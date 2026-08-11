import { NgModule } from '@angular/core';
import { PreloadAllModules, RouterModule, Routes } from '@angular/router';

const routes: Routes = [
  {
    path: 'timer',
    loadChildren: () => import('./sections/timer/timer.module').then(module => module.BlinkerTimerModule)
  },
  {
    path: 'floorplan-3d',
    loadChildren: () => import('./sections/settings/floorplan-3d.module').then(module => module.Floorplan3dModule)
  },
  {
    path: 'home-2d',
    loadChildren: () => import('./sections/settings/home-2d.module').then(module => module.Home2dModule)
  },
  { path: '', redirectTo: 'view/home', pathMatch: 'full' },
];

@NgModule({
  imports: [
    RouterModule.forRoot(routes, { preloadingStrategy: PreloadAllModules, relativeLinkResolution: 'legacy' })
  ],
  exports: [RouterModule]
})
export class AppRoutingModule { }
