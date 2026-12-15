import { HttpHeaders, HttpResponse } from '@angular/common/http';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../configs/api.config';
import { base64UrlEncode } from '../device-v2/ble-direct/wire';
import { parseRegistrationBindingRead, RegistrationBindingRead } from '../device-v2/registration-binding-contract';
import { DataService } from './data.service';
import { DeviceRegistrationDirectoryService } from './device-registration-directory.service';
import { DeviceblockListComponent } from '../../home/components/deviceblock-list/deviceblock-list';
import { DeviceSettingsPage } from '../../sections/device/device-settings/device-settings';
import { environment } from '../../../environments/environment';

vi.mock('../injectable/server.interceptor', async () => {
  const { HttpContextToken } = await import('@angular/common/http');
  return { GATEWAY_NO_AUTH_REPLAY: new HttpContextToken(() => false) };
});

const cloud = 'device_11111111-1111-4111-8111-111111111111';
const ble = 'ble_AAECAwQFBgcICQoLDA0ODw';
const unrelated = 'device_22222222-2222-4222-8222-222222222222';
const b64 = (length: number, value: number) => base64UrlEncode(new Uint8Array(length).fill(value));
const services: DeviceRegistrationDirectoryService[] = [];
afterEach(() => { for (const service of services.splice(0)) service.ngOnDestroy(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function harness(enabled = true, order = [cloud, ble, unrelated], realSetter = false) {
  const data = new DataService();
  // Legacy cases isolate the directory; the setter race below exercises real account lifecycle.
  if (realSetter) data.auth = { uuid: 'row34-owner', accessToken: 'synthetic-old-access',
    refreshToken: 'synthetic-old-refresh', tokenType: 'Bearer' };
  else (data as any)._auth = { uuid: 'row34-owner' };
  const device = (id: string, cloudEnabled: boolean) => ({ logicalDeviceId: id, cloudEnabled,
    tenantId: 'row34-tenant', name: 'Same display name', deviceType: cloudEnabled ? 'diy' : 'ble', state: 'active',
    credentialVersion: 1, locator: null, createdAt: 1, updatedAt: 1 });
  const loadInventory = (owner: string) => data.loadGatewayData({ id: owner } as any, order.map(id => device(id, id !== ble)) as any);
  loadInventory('row34-owner');
  const bindings = new Map<string, RegistrationBindingRead>([cloud, ble].map(id => [id, {
    contract: 'access-registration-binding-read-v1', logicalDeviceId: id, observedAtUtc: '2026-11-24T08:00:00.000Z',
    state: 'committed-current', binding: { rootBindingId: b64(16, 3), bindingRevision: 2,
      materialOwnerLogicalDeviceId: ble, sourceLogicalDeviceId: ble, targetLogicalDeviceId: cloud,
      sourceProduct: 'ble_direct', targetProduct: 'cloud', accessEpoch: 4,
      adminCredentialVersion: 1, cloudCredentialVersion: 1,
      proofKind: 'app-verified-installation-service-reconciled-v1' },
  }]));
  const pending = new Map<string, Subject<HttpResponse<unknown>>>();
  const http = { get: vi.fn((url: string) => {
    const id = hDeviceIds().find(id => url === API.DEVICE_V2.REGISTRATION_BINDING(id));
    if (!id) throw Error('Unexpected HTTP request');
    if (pending.has(id)) return pending.get(id)!;
    const binding = bindings.get(id);
    return binding ? of(new HttpResponse({ status: 200, headers: new HttpHeaders({ 'Cache-Control': 'private, no-store' }),
      body: { status: 200, data: binding } })) : throwError(() => Error('registration not found'));
  }) };
  const hDeviceIds = () => data.device.list as string[];
  const active = new BehaviorSubject(true);
  const service = enabled ? new DeviceRegistrationDirectoryService(http as any, data, { active } as any, true)
    : new DeviceRegistrationDirectoryService(http as any, data, { active } as any);
  services.push(service);
  return { data, service, http, bindings, active, pending, loadInventory };
}

describe('registration directory keyless candidate接线', () => {
  it('preserves raw order with the R19 Sortable list when directory display is folded', async () => {
    const h = await harness(); await h.service.refresh([cloud,ble],new AbortController().signal);
    const list=Object.create(DeviceblockListComponent.prototype);
    Object.assign(list,{dataService:h.data,deviceUi:{isOnline:()=>false},isSorting:false});
    expect(list.deviceDataList).toEqual([cloud,unrelated]);
    expect(list.rawDeviceDataList).toEqual([cloud,ble,unrelated]);
    list.isSorting=true;expect(list.deviceDataList).toEqual([cloud,ble,unrelated]);
    expect(h.data.device.list).toEqual([cloud,ble,unrelated]);
  });
  it('retires the entire pending batch across a same-account pause/resume generation', async () => {
    const h = await harness();
    for (const id of ['device_33333333-3333-4333-8333-333333333333', 'device_44444444-4444-4444-8444-444444444444']) {
      h.data.device.dict[id] = { ...h.data.getDevice(cloud)!, id, deviceName: id };
      h.data.device.list.push(id);
    }
    const ids = [...h.data.device.list] as string[];
    for (const id of ids.slice(0, 4)) h.pending.set(id, new Subject());
    const work = h.service.refresh(ids, new AbortController().signal);
    expect(h.http.get).toHaveBeenCalledTimes(4);
    h.active.next(false); h.active.next(true);
    await work;
    expect(h.http.get).toHaveBeenCalledTimes(4);
    expect(h.data.registrationDisplayIds(ids)).toEqual(ids);
  });

  it('makes no endpoint requests in the default product profile', async () => {
    const h = await harness(false);
    await h.service.refresh([cloud, ble], new AbortController().signal);
    expect(h.http.get).not.toHaveBeenCalled();
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud, ble]);
  });

  it('parses only exact committed-current keyless pairs and rejects invented owners, credentials and incomplete registrations', async () => {
    const h = await harness();
    const original = h.bindings.get(ble)!;
    expect(parseRegistrationBindingRead(original, ble)).toEqual(original);
    for (const invalid of [
      { ...original, state: 'prepared' }, { ...original, ownerUserId: 'invented' },
      { ...original, contract: 'access-registration-presence-v1' },
      { ...original, binding: { ...original.binding, controllerSecret: 'not metadata' } },
      { ...original, binding: { ...original.binding, cloudCredentialVersion: 2 } },
      { ...original, binding: { ...original.binding, materialOwnerLogicalDeviceId: cloud } },
      { ...original, binding: { ...original.binding, sourceLogicalDeviceId: cloud } },
      { ...original, logicalDeviceId: unrelated }, { ...original, observedAtUtc: '2026-02-30T00:00:00.000Z' },
    ]) expect(() => parseRegistrationBindingRead(invalid, ble)).toThrow('REGISTRATION_BINDING_READ_INVALID');
  });
  it('reads exact independent authoritative bindings and folds display without rewriting raw IDs or room membership', async () => {
    const h = await harness();
    h.data.room = { list: ['one'], dict: { one: [cloud, ble] } };
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud, ble]);
    await h.service.refresh([cloud, ble, unrelated], new AbortController().signal);
    expect(h.data.registrationDisplayIds([cloud, ble, unrelated])).toEqual([cloud, unrelated]);
    expect(h.data.registrationDeviceMembers(ble)).toEqual([cloud, ble]);
    expect(h.data.device.list).toEqual([cloud, ble, unrelated]);
    expect(h.data.room.dict.one).toEqual([cloud, ble]);
    expect(h.data.registrationDisplayIds([ble])).toEqual([ble]);
    expect(h.http.get.mock.calls.map(([url]) => url)).toContain(API.DEVICE_V2.REGISTRATION_BINDING(ble));
    expect(JSON.stringify(h.data.device.dict[ble])).not.toContain('rootBindingId');
  });

  it('rejects an unconfirmed binding and drops the group on authoritative read failure; late background responses cannot restore it', async () => {
    const h = await harness();
    const original = h.bindings.get(ble)!;
    h.bindings.set(ble, { ...original, state: 'unbound', binding: null });
    await h.service.refresh([cloud, ble], new AbortController().signal);
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud, ble]);
    h.bindings.set(ble, original);
    await h.service.refresh([cloud, ble], new AbortController().signal);
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud]);
    h.active.next(false);
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud, ble]);
    h.active.next(true);
    await h.service.refresh([cloud, ble], new AbortController().signal);
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud]);
    h.bindings.delete(ble);
    await h.service.refresh([cloud, ble], new AbortController().signal);
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud, ble]);
    h.pending.set(cloud, new Subject()); h.pending.set(ble, new Subject());
    const work = h.service.refresh([cloud, ble], new AbortController().signal);
    h.active.next(false);
    for (const subject of h.pending.values()) subject.next(new HttpResponse({ body: { status: 200, data: original } }));
    await work;
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud, ble]);
  });

  it('preserves original task IDs while exposing explicit access selection and raw editing', async () => {
    const h = await harness();
    await h.service.refresh([cloud, ble], new AbortController().signal);
    const list = Object.create(DeviceblockListComponent.prototype) as DeviceblockListComponent;
    let editing = false;
    const navigate = vi.fn();
    Object.assign(list, { dataService: h.data, deviceUi: { isOnline: () => false },
      cardEditor: { order: (_room: unknown, ids: string[]) => ids }, router: { navigate } });
    Object.defineProperty(list, 'isSorting', { get: () => editing });
    expect(list.deviceDataList).toEqual([cloud, unrelated]);
    list.gotoDashboard(list.deviceDataList[0]);
    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/device', cloud]);
    editing = true; expect(list.deviceDataList).toEqual([cloud, ble, unrelated]);
    editing = false;
    const navigateForward = vi.fn();
    const page = Object.create(DeviceSettingsPage.prototype) as DeviceSettingsPage;
    Object.assign(page, { id: ble, device: h.data.getDevice(ble), dataService: h.data,
      deviceShortcutService: { isAvailable: false }, navCtrl: { navigateForward } });
    const previous = environment.deployment;
    environment.deployment = { ...previous, tasks: true };
    try {
      const bleTimer = page.deviceMenuItems.find(item => item.id === 'timer')!;
      expect(bleTimer.disabled).toBe(true); expect(bleTimer.route).toBeUndefined();
      page.selectMenuItem(bleTimer); expect(navigateForward).not.toHaveBeenCalled();
      const alternate = page.deviceMenuItems.find(item => item.id === 'registered-access')!;
      page.selectMenuItem(alternate);
      expect(navigateForward).toHaveBeenLastCalledWith(`/device/${cloud}`);
      Object.assign(page, { id: cloud, device: h.data.getDevice(cloud) });
      const timer = page.deviceMenuItems.find(item => item.id === 'timer')!;
      expect(timer.route).toBe(`/device-manager/${cloud}/timer`);
      page.selectMenuItem(timer); expect(navigateForward).toHaveBeenLastCalledWith(timer.route);
      h.data.updateDeviceV2Presence(cloud, false, 1);
      h.data.getDevice(cloud)!.data.values = { power: false };
      h.data.getDevice(ble)!.data.values = { power: true };
      expect(page.deviceMenuItems.find(item => item.id === 'timer')!.route).toBe(timer.route);
      expect(h.data.getDevice(cloud)!.data.values).toEqual({ power: false });
      expect(h.data.getDevice(ble)!.data.values).toEqual({ power: true });
      h.data.invalidateRegistrationDirectory(ble);
      Object.assign(page, { id: ble, device: h.data.getDevice(ble) });
      navigateForward.mockClear(); page.selectMenuItem(alternate);
      expect(navigateForward).not.toHaveBeenCalled();
      expect(page.deviceMenuItems.find(item => item.id === 'timer')!.disabled).toBe(true);
      Object.assign(page, { id: cloud, device: h.data.getDevice(cloud) });
      expect(page.deviceMenuItems.find(item => item.id === 'timer')!.route).toBe(timer.route);
    } finally { environment.deployment = previous; }
  });
});

describe('row20 Cloud-to-BLE authoritative directory', () => {
  function forward(h: Awaited<ReturnType<typeof harness>>) {
    for (const [id, read] of h.bindings) h.bindings.set(id, { ...read, binding: {
      ...read.binding!, materialOwnerLogicalDeviceId: cloud,
      sourceLogicalDeviceId: cloud, targetLogicalDeviceId: ble,
      sourceProduct: 'cloud', targetProduct: 'ble_direct', cloudCredentialVersion: 2,
    } });
  }

  it('accepts only the exact two directions and positive u32 Cloud-source versions', async () => {
    const h = await harness();
    const reverse = h.bindings.get(cloud)!;
    forward(h);
    const read = h.bindings.get(cloud)!;
    for (const cloudCredentialVersion of [1, 2, 0xffffffff]) {
      const candidate = { ...read, binding: { ...read.binding!, cloudCredentialVersion } };
      expect(parseRegistrationBindingRead(candidate, cloud)).toEqual(candidate);
    }
    expect(parseRegistrationBindingRead(reverse, cloud)).toEqual(reverse);
    for (const invalid of [
      ...[0, -1, 1.5, 0x100000000, '2', null].map(cloudCredentialVersion =>
        ({ ...read, binding: { ...read.binding!, cloudCredentialVersion } })),
      { ...read, binding: { ...read.binding!, sourceProduct: 'lan' } },
      { ...read, binding: { ...read.binding!, targetProduct: 'cloud' } },
      { ...read, binding: { ...read.binding!, materialOwnerLogicalDeviceId: ble } },
      { ...read, binding: { ...read.binding!, controllerSecret: 'synthetic-forbidden' } },
      { ...read, state: 'prepared' },
      { ...reverse, binding: { ...reverse.binding!, cloudCredentialVersion: 2 } },
    ]) expect(() => parseRegistrationBindingRead(invalid, cloud)).toThrow('REGISTRATION_BINDING_READ_INVALID');
  });

  it('keeps the original Cloud card and exposes the real BLE alternative through the actual list and DataService', async () => {
    const h = await harness(); forward(h);
    const cloudDevice = h.data.getDevice(cloud);
    h.data.room = { list: ['one'], dict: { one: [cloud, ble] } };
    const refresh = vi.fn().mockResolvedValue(undefined);
    const list = Object.create(DeviceblockListComponent.prototype);
    Object.assign(list, { dataService: h.data, deviceUi: { isOnline: () => false, refreshCardStates: refresh },
      cardEditor: { order: (_room: unknown, ids: string[]) => ids, editing: () => false },
      registrationDirectory: h.service, router: { url: '/home/device' }, viewInitialized: true, appActive: true });
    list.refreshCardStates();
    await vi.waitFor(() => expect(list.deviceDataList).toEqual([cloud, unrelated]));
    expect(h.data.getDevice(cloud)).toBe(cloudDevice);
    expect(h.data.device.list).toEqual([cloud, ble, unrelated]);
    expect(h.data.room.dict.one).toEqual([cloud, ble]);
    expect(h.http.get.mock.calls.map(([url]) => url)).toEqual([
      API.DEVICE_V2.REGISTRATION_BINDING(cloud), API.DEVICE_V2.REGISTRATION_BINDING(ble),
      API.DEVICE_V2.REGISTRATION_BINDING(unrelated),
    ]);
    const page = Object.create(DeviceSettingsPage.prototype), navigateForward = vi.fn();
    Object.assign(page, { id: cloud, device: cloudDevice, dataService: h.data,
      deviceShortcutService: { isAvailable: false }, navCtrl: { navigateForward } });
    const alternate = page.deviceMenuItems.find((item: any) => item.id === 'registered-access');
    expect(alternate).toMatchObject({ title: '蓝牙接入', route: `/device/${ble}` });
    page.selectMenuItem(alternate);
    expect(navigateForward).toHaveBeenCalledExactlyOnceWith(`/device/${ble}`);
    h.data.invalidateRegistrationDirectory(cloud); navigateForward.mockClear();
    page.selectMenuItem(alternate);
    expect(navigateForward).not.toHaveBeenCalled();
    expect(list.deviceDataList).toEqual([cloud, ble, unrelated]);
    list.cardRead?.abort();
  });

  it('requires independent matching reads and rejects stale account responses for Cloud-source pairs', async () => {
    const h = await harness(true, [cloud, ble], true); forward(h);
    const read = h.bindings.get(ble)!;
    h.bindings.delete(ble);
    await h.service.refresh([cloud, ble], new AbortController().signal);
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud, ble]);
    h.bindings.set(ble, { ...read, binding: { ...read.binding!, bindingRevision: 3 } });
    await h.service.refresh([cloud, ble], new AbortController().signal);
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud, ble]);
    for (const [id, item] of h.bindings) h.bindings.set(id, { ...item, binding: { ...item.binding!, bindingRevision: 3 } });
    await h.service.refresh([cloud, ble], new AbortController().signal);
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud]);

    const oldReads = [h.bindings.get(cloud)!, h.bindings.get(ble)!];
    const tickets = vi.spyOn(h.data, 'beginRegistrationDirectoryRead');
    h.pending.set(cloud, new Subject()); h.pending.set(ble, new Subject());
    const pending = h.service.refresh([cloud, ble], new AbortController().signal);
    const stale = tickets.mock.results.map(result => result.value);
    h.data.auth = { uuid: 'new-owner', accessToken: 'synthetic-new-access',
      refreshToken: 'synthetic-new-refresh', tokenType: 'Bearer' };
    await pending; h.loadInventory('new-owner');
    stale.forEach((ticket, index) => h.data.acceptRegistrationDirectoryBinding(oldReads[index], ticket));
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud, ble]);
    h.pending.clear();
    await h.service.refresh([cloud, ble], new AbortController().signal);
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud]);
  });
});

describe('row20 actual homepage directory refresh', () => {
  it('refreshes both raw entries from the real list without touching the BLE task port', async () => {
    const h = await harness();
    const refresh = vi.fn().mockResolvedValue(undefined);
    const list = Object.create(DeviceblockListComponent.prototype);
    Object.assign(list, {dataService:h.data,deviceUi:{isOnline:()=>false,refreshCardStates:refresh},
      cardEditor:{order:(_room:unknown,ids:string[])=>ids,editing:()=>false},registrationDirectory:h.service,
      router:{url:'/home/device'},viewInitialized:true,appActive:true});
    list.refreshCardStates();
    await vi.waitFor(()=>expect(h.data.registrationDisplayIds([cloud,ble])).toEqual([cloud]));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(h.data.device.list).toEqual([cloud,ble,unrelated]);
    list.cardRead?.abort();
  });
});

describe('row20 alternate access navigation',()=> {
  it('keeps the second real entry reachable and rejects a retired menu snapshot',async()=>{
    const h=await harness();
    await h.service.refresh([cloud,ble],new AbortController().signal);
    const page=Object.create(DeviceSettingsPage.prototype);
    const navigateForward=vi.fn();
    Object.assign(page,{id:cloud,device:h.data.getDevice(cloud),dataService:h.data,
      deviceShortcutService:{isAvailable:false},navCtrl:{navigateForward}});
    const item=page.deviceMenuItems.find((item:any)=>item.id==='registered-access');
    expect(item?.route).toBe(`/device/${ble}`);
    page.selectMenuItem(item);expect(navigateForward).toHaveBeenCalledExactlyOnceWith(`/device/${ble}`);
    h.data.invalidateRegistrationDirectory(ble);navigateForward.mockClear();
    page.selectMenuItem(item);expect(navigateForward).not.toHaveBeenCalled();
    expect(h.data.device.list).toEqual([cloud,ble,unrelated]);
  });
});

describe('row20 real auth setter account race', () => {
  it.each([true, false])('retires old-account in-flight bindings and permits fresh new-account reads, enabled=%s', async enabled => {
    const h = await harness(enabled, [cloud, ble], true);
    const signal = new AbortController().signal;
    const initialEpoch = h.data.sessionEpoch;
    await h.service.refresh([cloud, ble], signal);
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual(enabled ? [cloud] : [cloud, ble]);
    h.data.user.permissions = ['synthetic-old-only'];
    const oldBindings = [...h.bindings.values()];
    const oldResponses = [new Subject<HttpResponse<unknown>>(), new Subject<HttpResponse<unknown>>()];
    h.pending.set(cloud, oldResponses[0]); h.pending.set(ble, oldResponses[1]);
    const tickets = vi.spyOn(h.data, 'beginRegistrationDirectoryRead');
    const oldWork = h.service.refresh([cloud, ble], signal);
    expect(oldResponses.map(subject => subject.observed)).toEqual([enabled, enabled]);
    const staleTickets = tickets.mock.results.map(result => result.value);
    const callsAtSwitch = h.http.get.mock.calls.length;

    // Invoke the public setter, including resetBlinkerMemory, epoch and authDataChanged.
    h.data.auth = { uuid: 'synthetic-new-owner', accessToken: 'synthetic-new-access',
      refreshToken: 'synthetic-new-refresh', tokenType: 'Bearer' };
    await oldWork;
    expect(h.data.sessionEpoch).toBe(initialEpoch + 1);
    expect(h.data.auth?.uuid).toBe('synthetic-new-owner');
    expect(h.data.device.list).toEqual([]);
    expect(h.data.user.permissions ?? []).not.toContain('synthetic-old-only');
    expect(oldResponses.every(subject => !subject.observed)).toBe(true);
    h.loadInventory('synthetic-new-owner');
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud, ble]);

    oldResponses.forEach((subject, index) => {
      subject.next(new HttpResponse({status:200,headers:new HttpHeaders({'Cache-Control':'no-store'}),
        body:{status:200,data:oldBindings[index]}}));
      subject.complete();
    });
    // Also exercise the real ticket fence if an adapter delivers after cancellation.
    staleTickets.forEach((ticket,index) => h.data.acceptRegistrationDirectoryBinding(oldBindings[index],ticket));
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual([cloud, ble]);
    expect(h.http.get).toHaveBeenCalledTimes(callsAtSwitch);
    expect(h.data.user.permissions ?? []).not.toContain('synthetic-old-only');

    h.pending.clear();
    for (const [id,binding] of h.bindings) h.bindings.set(id,{...binding,
      binding:{...binding.binding!,rootBindingId:b64(16,9)}});
    await h.service.refresh([cloud, ble],signal);
    expect(h.data.registrationDisplayIds([cloud, ble])).toEqual(enabled ? [cloud] : [cloud, ble]);
    expect(h.http.get).toHaveBeenCalledTimes(enabled ? callsAtSwitch + 2 : 0);
    expect(h.data.registrationDeviceScope()?.accountId).toBe('synthetic-new-owner');
  });
});
