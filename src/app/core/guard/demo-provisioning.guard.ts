import { Injectable } from '@angular/core';
import { CanActivate, CanActivateChild, Router } from '@angular/router';
import { BLINKER_DEMO_ENABLED } from '../services/demo-mode';

@Injectable({ providedIn: 'root' })
export class DemoProvisioningGuard implements CanActivate, CanActivateChild {
  constructor(private router: Router) { }

  canActivate() {
    return BLINKER_DEMO_ENABLED ? this.router.parseUrl('/view/home') : true;
  }

  canActivateChild() {
    return this.canActivate();
  }
}
