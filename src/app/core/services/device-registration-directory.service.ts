import { environment } from '../../../environments/environment';
import { HttpClient } from '@angular/common/http';
import { Inject, Injectable, InjectionToken, OnDestroy } from '@angular/core';
import { Subscription } from 'rxjs';
import { HttpRegistrationBindingApi } from '../device-v2/registration-binding-api';
import { bleControllerCredentialChanges } from '../device-v2/ble-direct/credential-store';
import { DataService } from './data.service';
import { AppVisibilityService } from './app-visibility.service';
import { isGatewayRoutedDevice } from '../device-v2/device-routing';

// The normal metadata endpoint is a candidate contract, not an assumed product
// capability. A reviewed QA/provider integration must opt in explicitly.
export const REGISTRATION_DIRECTORY_ENABLED = new InjectionToken<boolean>('REGISTRATION_DIRECTORY_ENABLED',
  { providedIn: 'root', factory: () => Object.getOwnPropertyDescriptor(environment, 'registrationDirectoryEnabled')?.value === true });

/** Foreground, read-only keyless registration metadata. No discovery, credential
 * installation, allocation or reconnect. Disabled by default. */
@Injectable({ providedIn: 'root' })
export class DeviceRegistrationDirectoryService implements OnDestroy {
  private readonly api: HttpRegistrationBindingApi;
  private readonly subscriptions = new Subscription();
  private readonly requests = new Set<AbortController>();
  private active = true;
  private destroyed = false;
  private generation = 0;

  constructor(http: HttpClient, private readonly data: DataService, visibility: AppVisibilityService,
    @Inject(REGISTRATION_DIRECTORY_ENABLED) private readonly enabled = false) {
    this.api = new HttpRegistrationBindingApi(http);
    this.subscriptions.add(visibility.active.subscribe(active => {
      this.active = active;
      if (!active) { this.cancel(); data.invalidateRegistrationDirectory(); }
    }));
    this.subscriptions.add(data.authDataChanged.subscribe(() => this.cancel()));
    this.subscriptions.add(bleControllerCredentialChanges.subscribe(change => {
      const scope = data.registrationDeviceScope();
      if (scope?.authority !== change.authority || scope.accountId !== change.accountId) return;
      this.cancel();
      data.invalidateRegistrationDirectory(change.logicalDeviceId);
    }));
  }

  async refresh(ids: readonly string[], signal: AbortSignal): Promise<void> {
    if (!this.enabled || !this.active || this.destroyed || signal.aborted || !this.data.registrationDeviceScope()) return;
    const expected = this.data.registrationDeviceScope()!;
    const generation = this.generation;
    const current = () => {
      const value = this.data.registrationDeviceScope();
      return value?.authority === expected.authority && value.accountId === expected.accountId
        && value.region === expected.region && value.sessionEpoch === expected.sessionEpoch;
    };
    const expanded = [...new Set(ids.flatMap(id => this.data.registrationDeviceMembers(id)))].filter(id => {
      const device = this.data.getDevice(id);
      return device?.config.mode === 'bbp2' && device.config.isShared === false && !device.config.disabled
        && !device.config.isPreview && !isGatewayRoutedDevice(device) && device.deviceType !== 'edge-hub'
        && device.tenantId && typeof device.cloudEnabled === 'boolean';
    });
    // A lone method cannot form a pair. Ordinary single-method inventories do
    // not need extra requests just to remain ordinary device cards.
    if (expanded.length > 256 || !expanded.some(id => this.data.getDevice(id)?.cloudEnabled === true)
      || !expanded.some(id => this.data.getDevice(id)?.cloudEnabled === false)) return;
    for (let offset = 0; offset < expanded.length; offset += 4) {
      if (!this.active || this.destroyed || signal.aborted || generation !== this.generation || !current()) return;
      await Promise.allSettled(expanded.slice(offset, offset + 4).map(id => this.read(id, signal)));
    }
  }

  private async read(id: string, signal: AbortSignal): Promise<void> {
    const ticket = this.data.beginRegistrationDirectoryRead(id);
    if (!ticket) return;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    this.requests.add(controller);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) controller.abort();
    try {
      // Only the normal keyless read contract is accepted. Presence responses
      // and locally invented alias fields can never stand in for this snapshot.
      const binding = await this.api.read(id, controller.signal);
      if (!controller.signal.aborted && this.active && !this.destroyed)
        this.data.acceptRegistrationDirectoryBinding(binding, ticket);
    } catch {
      if (!controller.signal.aborted && this.active && !this.destroyed)
        this.data.rejectRegistrationDirectoryRead(ticket);
    } finally {
      signal.removeEventListener('abort', cancel);
      this.requests.delete(controller);
    }
  }

  private cancel(): void {
    this.generation++;
    this.data.cancelRegistrationDirectoryReads();
    for (const request of this.requests) request.abort();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.cancel();
    this.subscriptions.unsubscribe();
  }
}
