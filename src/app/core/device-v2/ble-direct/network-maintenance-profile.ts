import { InjectionToken } from '@angular/core';
// Capability opt-in only. No ordinary production/lab build enables this token.
export const NETWORK_MAINTENANCE_ENABLED = new InjectionToken<boolean>('network maintenance v1 enabled',
  {providedIn: 'root', factory: () => false});
