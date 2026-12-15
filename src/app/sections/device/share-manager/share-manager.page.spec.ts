import { ShareManagerPage } from './share-manager.page';
import { Subject } from 'rxjs';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Capacitor } from '@capacitor/core';
import { API } from '../../../configs/api.config';
import { DataService } from '../../../core/services/data.service';
import { UserService } from '../../../core/services/user.service';
import { DeviceV2SharingService } from '../../../core/services/device-v2-sharing.service';
import { NoticeService } from '../../../core/services/notice.service';

describe('ShareManagerPage input and inventory', () => {
  function fixture() {
    const sharing = { acceptInvitation: vi.fn(), leaveShare: vi.fn(), listReceived: vi.fn().mockResolvedValue([]), listDevice: vi.fn(),
      listPendingInvitations: vi.fn().mockResolvedValue({ items: [], nextCursor: null }) };
    const data: any = { auth: { uuid: 'reader', accessToken: 'test-access' }, sessionEpoch: 1,
      device: { list: [], dict: {} }, share: { byDevice: {}, received: [] },
      authDataChanged: new Subject<void>(), deviceDataLoader: new Subject<boolean>() };
    const users = { getAllInfo: vi.fn().mockResolvedValue(true) };
    const notices = { showToast: vi.fn() };
    const alerts = { create: vi.fn().mockResolvedValue({ present: async () => {} }) };
    const invitation = { stage: vi.fn().mockReturnValue(true), stageDirected: vi.fn().mockReturnValue(true), code: 'A'.repeat(43) };
    const nav = { navigateForward: vi.fn() };
    const bookmarks = { load: vi.fn(), remove: vi.fn() };
    const page = new ShareManagerPage(sharing as any, data, users as any, alerts as any, notices as any,
      invitation as any, nav as any, bookmarks as any, { markForCheck: vi.fn() } as any);
    return { page, sharing, data, alerts, invitation, nav, notices };
  }
  it('keeps owner and received categories and sends paste to confirmation, never directly accepts', async () => {
    const f = fixture();
    expect(f.page.tab).toBe('sharing');
    f.page.changeTab('received');
    expect(f.page.tab).toBe('received');
    f.page.changeTab('sharing');
    expect(f.page.tab).toBe('sharing');
    f.page.changeTab('other');
    expect(f.page.tab).toBe('sharing');
    await f.page.showAcceptInvitation();
    const confirm = f.alerts.create.mock.calls[0][0].buttons[1];
    confirm.handler({ code: 'diandeng://share/' + 'A'.repeat(43) });
    expect(f.invitation.stage).toHaveBeenCalledOnce();
    expect(f.nav.navigateForward).toHaveBeenCalledWith(['/share-invitation', 'A'.repeat(43)]);
    expect(f.sharing.acceptInvitation).not.toHaveBeenCalled();
    f.invitation.stage.mockReturnValue(false); expect(confirm.handler({ code: 'bad' })).toBe(false);
    expect(f.nav.navigateForward).toHaveBeenCalledOnce();
  });
  it('keeps received devices usable when an owner inventory fails', async () => {
    const f = fixture(); f.data.device.list = ['own-device'];
    f.sharing.listDevice.mockRejectedValue(new Error('offline'));
    f.sharing.listReceived.mockResolvedValue([{ logicalDeviceId: 'shared' }]);
    await f.page.loadShares();
    expect(f.page.receivedDevices).toEqual([{ logicalDeviceId: 'shared' }]);
    expect(f.page.loadError).toContain('部分'); expect(f.page.loaded).toBe(true);
  });
  it('keeps owned devices separate from received shares with the new category controls', () => {
    const f = fixture();
    f.data.device = { list: ['owned', 'shared'], dict: {
      owned: { config: { isShared: false } }, shared: { config: { isShared: true } },
    } };
    f.data.share.received = [{ logicalDeviceId: 'shared' }];
    expect(f.page.shareableDeviceList).toEqual(['owned']);
    expect(f.page.receivedDevices).toEqual([{ logicalDeviceId: 'shared' }]);
  });
  it('cannot write old-account inventory back after an account change', async () => {
    const f = fixture(); let resolve!: (v: unknown) => void;
    f.sharing.listReceived.mockReturnValue(new Promise(done => { resolve = done; }));
    const task = f.page.loadShares(); f.data.sessionEpoch++;
    resolve([{ logicalDeviceId: 'old-account' }]); await task;
    expect(f.data.share.received).toEqual([]);
  });

  it('shows only real pending invitations, paginates and opens the common confirmation page', async () => {
    const f = fixture(), id = 'A'.repeat(22);
    f.sharing.listPendingInvitations.mockResolvedValueOnce({ items: [{ invitationId: id }] as any, nextCursor: id as any });
    await f.page.loadPendingInvitations(); expect(f.page.pendingInvitations).toHaveLength(1);
    expect(f.page.receivedDevices).toHaveLength(0);
    f.page.openPendingInvitation(id); expect(f.invitation.stageDirected).toHaveBeenCalledWith(id);
    expect(f.nav.navigateForward).toHaveBeenCalledWith('/share-invitation');
    expect(f.sharing.acceptInvitation).not.toHaveBeenCalled();
    f.sharing.listPendingInvitations.mockResolvedValueOnce({ items: [{ invitationId: 'other' }] as any, nextCursor: null });
    await f.page.loadPendingInvitations(true); expect(f.page.pendingInvitations).toHaveLength(2);
    expect(f.sharing.listPendingInvitations).toHaveBeenLastCalledWith(id);
  });

  it('isolates inbox failures and clears loaded and late old-account entries', async () => {
    const f = fixture(); f.page.ngOnInit();
    f.sharing.listPendingInvitations.mockRejectedValueOnce(new Error('offline'));
    await f.page.loadPendingInvitations(); expect(f.page.invitationError).toContain('暂未刷新');
    expect(f.page.loadError).toBe('');
    f.page.pendingInvitations = [{ invitationId: 'old' }] as any;
    let resolve!: (v: unknown) => void;
    f.sharing.listPendingInvitations.mockReturnValue(new Promise(done => { resolve = done; }));
    const task = f.page.loadPendingInvitations(); f.data.auth = null; f.data.sessionEpoch++; f.data.authDataChanged.next();
    expect(f.page.pendingInvitations).toEqual([]);
    resolve({ items: [{ invitationId: 'old' }], nextCursor: null }); await task;
    expect(f.page.pendingInvitations).toEqual([]); f.page.ngOnDestroy();
  });
});

describe('ShareManagerPage leave operation ownership', () => {
  let page: ShareManagerPage;
  let data: DataService;
  let users: UserService;
  let http: HttpTestingController;
  let inventory: ReturnType<typeof vi.spyOn>;
  let notices: { showToast: ReturnType<typeof vi.fn>; hideLoading: ReturnType<typeof vi.fn> };
  let cd: { markForCheck: ReturnType<typeof vi.fn> };
  const deviceId = 'synthetic-device';
  const auth = { accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh', tokenType: 'bearer', uuid: 'synthetic-a' };
  const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  const left = (id = deviceId, pending = false) => ({ status: 200, data: {
    logicalDeviceId: id, replayed: false, realtimeRefreshPending: pending,
    share: { shareId: 'synthetic-share', role: 'viewer', commandEndpointKeys: null,
      version: 2, state: 'revoked', createdAt: 1000, updatedAt: 2000, revokedAt: 2000 },
  } });

  function flushReads(userValid = true) {
    for (const request of http.match(request => request.method === 'GET')) {
      if (request.request.url === API.AUTH.ME) request.flush({ data: userValid ? { id: data.auth?.uuid || 'synthetic-a', nickname: 'Synthetic' } : {} });
      else if (request.request.url === API.ACCOUNT.REGIONS) request.flush({ data: { revision: 0, order: [], rooms: {} } });
      else if (request.request.url === API.DEVICE_V2.INVITATION_INBOX) request.flush({ status: 200, data: { items: [], nextCursor: null } });
      else if ([API.DEVICE_V2.LIST, API.DEVICE_V2.RECEIVED_SHARES].includes(request.request.url)) request.flush({ status: 200, data: { devices: [] } });
      else throw new Error('UNEXPECTED_SYNTHETIC_GET');
    }
  }

  async function changeOwner(change: 'logout' | 'switch' | 'destroy') {
    if (change === 'destroy') page.ngOnDestroy();
    else if (change === 'logout') await data.removeAuthData();
    else await data.setAuthData({ ...auth, uuid: 'synthetic-b' });
    await tick();
    flushReads();
    await tick();
    cd.markForCheck.mockClear();
  }

  beforeEach(async () => {
    localStorage.clear(); sessionStorage.clear();
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('REAL_NETWORK_FORBIDDEN'); });
    vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => { throw new Error('REAL_NETWORK_FORBIDDEN'); });
    notices = { showToast: vi.fn().mockResolvedValue(undefined), hideLoading: vi.fn().mockResolvedValue(undefined) };
    cd = { markForCheck: vi.fn() };
    TestBed.configureTestingModule({ providers: [DataService, UserService, DeviceV2SharingService,
      { provide: NoticeService, useValue: notices }, provideHttpClient(), provideHttpClientTesting()] });
    data = TestBed.inject(DataService); users = TestBed.inject(UserService); http = TestBed.inject(HttpTestingController);
    await data.setAuthData(auth);
    inventory = vi.spyOn(users, 'getAllInfo');
    page = new ShareManagerPage(TestBed.inject(DeviceV2SharingService), data, users, {} as never,
      notices as never, {} as never, {} as never, { load: vi.fn() } as never, cd as never);
    page.ngOnInit();
  });

  afterEach(() => {
    try {
      page.ngOnDestroy();
      http.verify();
      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect(XMLHttpRequest.prototype.send).not.toHaveBeenCalled();
    } finally { TestBed.resetTestingModule(); vi.restoreAllMocks(); }
  });

  it.each([false, true])('preserves the normal DELETE, inventory and success message with syncPending=%s', async pending => {
    const task = page.leaveShare(deviceId);
    const request = http.expectOne(API.DEVICE_V2.RECEIVED_SHARE(deviceId));
    expect(request.request.method).toBe('DELETE');
    expect(request.request.body).toBeNull();
    request.flush(left(deviceId, pending));
    await tick(); flushReads(); await tick(); flushReads(); await task;
    expect(inventory).toHaveBeenCalledOnce();
    expect(notices.showToast).toHaveBeenCalledWith(pending ? '已退出分享，通信权限同步中' : '已退出分享');
    expect(page.busyDeviceId).toBe('');
  });

  for (const outcome of ['success', 'error'] as const) {
    it.each(['logout', 'switch', 'destroy'] as const)(`retires late DELETE ${outcome} after %s`, async change => {
      const task = page.leaveShare(deviceId);
      const request = http.expectOne(API.DEVICE_V2.RECEIVED_SHARE(deviceId));
      await changeOwner(change);
      if (outcome === 'success') request.flush(left());
      else request.flush({}, { status: 503, statusText: 'Synthetic unavailable' });
      await tick(); flushReads(); await tick(); flushReads(); await task;
      expect(inventory).not.toHaveBeenCalled();
      expect(notices.showToast).not.toHaveBeenCalled();
      expect(console.error).not.toHaveBeenCalled();
      expect(cd.markForCheck).not.toHaveBeenCalled();
    });
  }

  it.each(['logout', 'switch', 'destroy'] as const)('ignores late real inventory after %s', async change => {
    const task = page.leaveShare(deviceId);
    http.expectOne(API.DEVICE_V2.RECEIVED_SHARE(deviceId)).flush(left());
    await tick();
    const requests = http.match(request => request.method === 'GET');
    expect(requests).toHaveLength(4);
    await changeOwner(change);
    for (const request of requests) {
      if (request.request.url === API.AUTH.ME) request.flush({ data: { id: 'synthetic-a', nickname: 'Old' } });
      else if (request.request.url === API.ACCOUNT.REGIONS) request.flush({ data: { revision: 0, order: [], rooms: {} } });
      else request.flush({ data: { devices: [] } });
    }
    await tick(); flushReads(); await tick(); await task;
    expect(notices.showToast).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
    expect(cd.markForCheck).not.toHaveBeenCalled();
  });

  it('keeps a committed leave as success when only current inventory fails', async () => {
    const task = page.leaveShare(deviceId);
    http.expectOne(API.DEVICE_V2.RECEIVED_SHARE(deviceId)).flush(left());
    await tick(); flushReads(false); await task;
    expect(data.userLoadError.value).toBeInstanceOf(Error);
    expect(notices.showToast).toHaveBeenCalledExactlyOnceWith('已退出分享');
  });

  it.each(['resolve', 'reject'] as const)('does not clear a successor operation when the old toast %s', async outcome => {
    let finish!: () => void, reject!: (error: Error) => void;
    notices.showToast.mockReturnValueOnce(new Promise<void>((resolve, refuse) => { finish = resolve; reject = refuse; }));
    const old = page.leaveShare(deviceId);
    http.expectOne(API.DEVICE_V2.RECEIVED_SHARE(deviceId)).flush(left());
    await tick(); flushReads(); await tick(); flushReads(); await tick();
    expect(notices.showToast).toHaveBeenCalledOnce();
    await changeOwner('switch');
    const newer = page.leaveShare('synthetic-new-device');
    const requests = http.match(API.DEVICE_V2.RECEIVED_SHARE('synthetic-new-device'));
    if (outcome === 'resolve') finish(); else reject(new Error('Synthetic late toast failure'));
    await old;
    const observed = { requests: requests.length, busy: page.busyDeviceId, toasts: notices.showToast.mock.calls.length,
      errors: vi.mocked(console.error).mock.calls.length, marks: cd.markForCheck.mock.calls.length };
    for (const request of requests) request.flush({}, { status: 503, statusText: 'Synthetic unavailable' });
    await newer;
    expect(observed).toEqual({ requests: 1, busy: 'synthetic-new-device', toasts: 1, errors: 0, marks: 0 });
  });

  it.each(['resolve', 'reject'] as const)('retires a pending error toast on destroy when it %s', async outcome => {
    let finish!: () => void, reject!: (error: Error) => void;
    notices.showToast.mockReturnValueOnce(new Promise<void>((resolve, refuse) => { finish = resolve; reject = refuse; }));
    const task = page.leaveShare(deviceId);
    const settled = task.then(() => 'resolved', () => 'rejected');
    http.expectOne(API.DEVICE_V2.RECEIVED_SHARE(deviceId)).flush({}, { status: 503, statusText: 'Synthetic unavailable' });
    await tick();
    expect(notices.showToast).toHaveBeenCalledOnce();
    await changeOwner('destroy');
    if (outcome === 'resolve') finish(); else reject(new Error('Synthetic late toast failure'));
    expect(await settled).toBe('resolved');
    expect(cd.markForCheck).not.toHaveBeenCalled();
  });
});
