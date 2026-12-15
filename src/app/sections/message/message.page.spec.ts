import 'zone.js';

import { provideZoneChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  ActivatedRoute,
  convertToParamMap,
  type ParamMap,
  provideRouter,
  Router,
} from '@angular/router';
import { provideIonicAngular } from '@ionic/angular/standalone';
import {
  InfiniteScrollCustomEvent,
  RefresherCustomEvent,
} from '@ionic/angular';
import { BehaviorSubject } from 'rxjs';
import { Capacitor } from '@capacitor/core';
import { Ntfy } from 'capacitor-ntfy';
import { AppVisibilityService } from '../../core/services/app-visibility.service';
import { NTFY_CONFIG } from '../../configs/ntfy.config';

const notificationConfig = NTFY_CONFIG as { enabled: boolean };
const originalNotificationEnabled = notificationConfig.enabled;
vi.mock('capacitor-ntfy', () => ({ Ntfy: {
  getNotificationPermission: vi.fn(), requestNotificationPermission: vi.fn(),
  openAppSettings: vi.fn(), start: vi.fn(), publish: vi.fn(),
} }));

import { MessageItem } from './message.model';
import { MessagePage } from './message.page';
import { MessageService } from './message.service';
import { DeviceV2ShareInvitationService } from 'src/app/core/services/device-v2-share-invitation.service';
import { TabProfileComponent } from '../../home/components/tab-profile/tab-profile';

describe('MessagePage', () => {
  let fixture: ComponentFixture<MessagePage>;
  let page: MessagePage;
  let service: ReturnType<typeof createMessageService>;
  let queryParamMap: BehaviorSubject<ParamMap>;
  let appActive: BehaviorSubject<boolean>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('web');
    notificationConfig.enabled = true;
    appActive = new BehaviorSubject(true);
    vi.mocked(Ntfy.getNotificationPermission).mockReset().mockResolvedValue({ state: 'prompt' });
    vi.mocked(Ntfy.requestNotificationPermission).mockReset().mockResolvedValue({ state: 'granted' });
    vi.mocked(Ntfy.openAppSettings).mockReset().mockResolvedValue(undefined);
    service = createMessageService();
    queryParamMap = new BehaviorSubject(convertToParamMap({}));

    await TestBed.configureTestingModule({
      imports: [MessagePage],
      providers: [
        provideZoneChangeDetection(),
        provideIonicAngular(),
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { queryParamMap },
        },
        { provide: MessageService, useValue: service },
        { provide: AppVisibilityService, useValue: { active: appActive } },
        { provide: DeviceV2ShareInvitationService, useValue: { stageDirected: vi.fn().mockReturnValue(true), accept: vi.fn() } },
      ],
    }).compileComponents();

  });

  afterEach(() => {
    fixture?.destroy();
    notificationConfig.enabled = originalNotificationEnabled;
    vi.restoreAllMocks();
  });

  function createFixture(beforeDetect?: () => void): void {
    fixture = TestBed.createComponent(MessagePage);
    page = fixture.componentInstance;
    beforeDetect?.();
    fixture.detectChanges();
  }

  async function renderPermissions(): Promise<void> {
    vi.mocked(Capacitor.getPlatform).mockReturnValue('android');
    createFixture();
    await permissionSettled();
    expect(permissionBanner()).not.toBeNull();
    expect(Ntfy.getNotificationPermission).toHaveBeenCalledTimes(1);
  }

  async function permissionSettled(): Promise<void> {
    for (let index = 0; index < 24; index++) await Promise.resolve();
    fixture.detectChanges();
  }

  function permissionBanner(): HTMLElement | null {
    return fixture.nativeElement.querySelector('[data-testid="notification-permission"]');
  }

  function permissionButton(): HTMLButtonElement {
    const button = permissionBanner()?.querySelector('button');
    expect(button).toBeTruthy();
    return button as HTMLButtonElement;
  }

  it.each(['empty', 'error', 'loading'] as const)('keeps explicit permission action reachable with inbox %s', async state => {
    service.errorMessage = state === 'error' ? '消息服务暂时不可用' : null;
    service.loading = state === 'loading';
    service.hasLoaded = state === 'empty';
    service.init.mockImplementation(() => new Promise(() => {}));
    await renderPermissions();
    expect(permissionButton().getAttribute('aria-label')).toBe('申请通知权限');
    expect(Ntfy.requestNotificationPermission).not.toHaveBeenCalled();
    permissionButton().click();
    await permissionSettled();
    expect(Ntfy.requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(permissionBanner()?.textContent).toContain('系统通知权限已允许');
    expect(permissionBanner()?.textContent).not.toMatch(/已连接|可收到|已送达/);
    expect(Ntfy.start).not.toHaveBeenCalled();
    expect(Ntfy.publish).not.toHaveBeenCalled();
    expect(service.loadFirst).not.toHaveBeenCalled();
    expect(service.refresh).not.toHaveBeenCalled();
  });

  it.each(['web', 'disabled'] as const)('does not expose native permissions for %s', async mode => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue(mode === 'web' ? 'web' : 'android');
    notificationConfig.enabled = mode !== 'disabled';
    createFixture(); await permissionSettled();
    expect(permissionBanner()).toBeNull();
    expect(Ntfy.getNotificationPermission).not.toHaveBeenCalled();
    expect(appActive.observed).toBe(false);
  });

  it.each(['granted', 'unsupported'] as const)('shows %s without prompting or a misleading action', async state => {
    vi.mocked(Ntfy.getNotificationPermission).mockResolvedValue({ state });
    await renderPermissions();
    expect(permissionBanner()?.textContent).toContain(state === 'granted' ? '系统通知权限已允许' : '此平台不支持通知权限');
    expect(permissionBanner()?.querySelector('button')).toBeNull();
    expect(Ntfy.requestNotificationPermission).not.toHaveBeenCalled();
    expect(Ntfy.openAppSettings).not.toHaveBeenCalled();
  });

  it('opens only this app settings on denied and re-reads on foreground return', async () => {
    vi.mocked(Ntfy.getNotificationPermission).mockResolvedValue({ state: 'denied' });
    await renderPermissions();
    expect(permissionButton().getAttribute('aria-label')).toBe('打开系统通知设置');
    permissionButton().click(); await permissionSettled();
    expect(Ntfy.openAppSettings).toHaveBeenCalledTimes(1);
    expect(Ntfy.requestNotificationPermission).not.toHaveBeenCalled();
    appActive.next(false);
    vi.mocked(Ntfy.getNotificationPermission).mockResolvedValue({ state: 'granted' });
    appActive.next(true); await permissionSettled();
    expect(permissionBanner()?.textContent).toContain('系统通知权限已允许');
    expect(permissionBanner()?.querySelector('button')).toBeNull();
    expect(Ntfy.start).not.toHaveBeenCalled();
  });

  it('coalesces repeated clicks and a foreground event while a prompt is pending', async () => {
    let release!: (value: { state: 'denied' }) => void;
    vi.mocked(Ntfy.requestNotificationPermission).mockReturnValue(new Promise(resolve => { release = resolve; }));
    await renderPermissions();
    const button = permissionButton(); button.click(); button.click();
    await permissionSettled();
    expect(button.disabled).toBe(true);
    expect(Ntfy.requestNotificationPermission).toHaveBeenCalledTimes(1);
    appActive.next(false); appActive.next(true);
    vi.mocked(Ntfy.getNotificationPermission).mockResolvedValue({ state: 'denied' });
    release({ state: 'denied' }); await permissionSettled();
    expect(permissionButton().disabled).toBe(false);
    expect(Ntfy.requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(Ntfy.getNotificationPermission).toHaveBeenCalledTimes(3);
    expect(Ntfy.openAppSettings).not.toHaveBeenCalled();
  });

  it.each(['read', 'request', 'settings'] as const)('releases busy after %s failure and retries from the rendered button', async failure => {
    if (failure === 'read') vi.mocked(Ntfy.getNotificationPermission).mockRejectedValueOnce(new Error('private-detail'));
    if (failure === 'settings') vi.mocked(Ntfy.getNotificationPermission).mockResolvedValue({ state: 'denied' });
    if (failure === 'request') vi.mocked(Ntfy.requestNotificationPermission).mockRejectedValueOnce(new Error('private-detail'));
    if (failure === 'settings') vi.mocked(Ntfy.openAppSettings).mockRejectedValueOnce(new Error('private-detail'));
    await renderPermissions();
    if (failure !== 'read') { permissionButton().click(); await permissionSettled(); }
    expect(permissionBanner()?.textContent).toContain('失败');
    expect(permissionBanner()?.textContent).not.toContain('private-detail');
    expect(permissionButton().disabled).toBe(false);
    permissionButton().click(); await permissionSettled();
    expect(permissionBanner()?.textContent).not.toContain('失败');
    if (failure === 'read') expect(Ntfy.requestNotificationPermission).not.toHaveBeenCalled();
    if (failure === 'request') expect(Ntfy.requestNotificationPermission).toHaveBeenCalledTimes(2);
    if (failure === 'settings') expect(Ntfy.openAppSettings).toHaveBeenCalledTimes(2);
  });

  it.each(['granted', 'unsupported'] as const)('makes a failed foreground read retryable after %s', async state => {
    vi.mocked(Ntfy.getNotificationPermission).mockResolvedValue({ state });
    await renderPermissions();
    expect(permissionBanner()?.querySelector('button')).toBeNull();
    appActive.next(false);
    vi.mocked(Ntfy.getNotificationPermission).mockRejectedValueOnce(new Error('private-detail'));
    appActive.next(true); await permissionSettled();
    expect(permissionBanner()?.textContent).toContain('读取失败');
    expect(permissionButton().getAttribute('aria-label')).toBe('重试读取通知权限');
    expect(permissionButton().disabled).toBe(false);
    permissionButton().click(); await permissionSettled();
    expect(permissionBanner()?.querySelector('button')).toBeNull();
    expect(permissionBanner()?.textContent).not.toContain('失败');
    expect(Ntfy.requestNotificationPermission).not.toHaveBeenCalled();
    expect(Ntfy.openAppSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['leave', false], ['destroy', false], ['leave', true], ['destroy', true],
  ] as const)('retires permission callbacks on %s (rejected=%s)', async (exit, rejected) => {
    let release!: (value: { state: 'granted' }) => void;
    let reject!: (error: Error) => void;
    vi.mocked(Ntfy.requestNotificationPermission).mockReturnValue(new Promise((resolve, fail) => {
      release = resolve; reject = fail;
    }));
    await renderPermissions(); permissionButton().click(); await permissionSettled();
    expect(appActive.observed).toBe(true);
    if (exit === 'destroy') fixture.destroy();
    else (page as unknown as { ionViewWillLeave(): void }).ionViewWillLeave();
    const reads = vi.mocked(Ntfy.getNotificationPermission).mock.calls.length;
    appActive.next(false); appActive.next(true);
    if (rejected) reject(new Error('late private-detail'));
    else release({ state: 'granted' });
    for (let index = 0; index < 24; index++) await Promise.resolve();
    expect((page as any).notificationPermission).toBe('prompt');
    expect((page as any).notificationPermissionError).toBe('');
    expect(Ntfy.getNotificationPermission).toHaveBeenCalledTimes(reads);
    expect(appActive.observed).toBe(false);
    if (exit === 'leave') {
      vi.mocked(Ntfy.getNotificationPermission).mockResolvedValue({ state: 'denied' });
      (page as unknown as { ionViewWillEnter(): void }).ionViewWillEnter();
      await permissionSettled();
      expect(permissionBanner()?.textContent).toContain('系统通知权限未允许');
      expect(appActive.observed).toBe(true);
    }
  });

  it('waits for a retired prompt then reads afresh when the same cached page re-enters', async () => {
    let release!: (value: { state: 'granted' }) => void;
    vi.mocked(Ntfy.requestNotificationPermission).mockReturnValue(new Promise(resolve => { release = resolve; }));
    await renderPermissions(); permissionButton().click(); await permissionSettled();
    (page as unknown as { ionViewWillLeave(): void }).ionViewWillLeave();
    let read!: (value: { state: 'denied' }) => void;
    vi.mocked(Ntfy.getNotificationPermission).mockReturnValueOnce(new Promise(resolve => { read = resolve; }));
    (page as unknown as { ionViewWillEnter(): void }).ionViewWillEnter();
    await permissionSettled();
    expect(permissionButton().disabled).toBe(true);
    expect(Ntfy.getNotificationPermission).toHaveBeenCalledTimes(2);
    release({ state: 'granted' }); await permissionSettled();
    expect((page as any).notificationPermission).toBe('unknown');
    expect(Ntfy.getNotificationPermission).toHaveBeenCalledTimes(3);
    read({ state: 'denied' }); await permissionSettled();
    expect(permissionButton().getAttribute('aria-label')).toBe('打开系统通知设置');
    expect(Ntfy.requestNotificationPermission).toHaveBeenCalledTimes(1);
  });

  it('loads the first page after initializing an empty state', async () => {
    service.hasLoaded = false;
    createFixture();

    await vi.waitFor(() => {
      expect(service.init).toHaveBeenCalled();
      expect(service.loadFirst).toHaveBeenCalled();
    });
  });

  it('renders server content and falls back safely for unknown message types', () => {
    service.items = [
      message({
        id: 'share-1',
        type: 'share.accepted',
        category: 'device_sharing',
        title: '设备共享已接受',
        body: '你的设备共享邀请已被接受。',
      }),
      message({
        id: 'future-1',
        type: 'future.type',
        category: 'future_category',
        title: '服务端未知类型标题',
        body: '服务端未知类型正文',
      }),
    ];
    service.summary.categories = {
      device_sharing: 2,
      future_category: 7,
    };
    createFixture();

    const element = fixture.nativeElement as HTMLElement;
    const categories = Array.from(
      element.querySelectorAll<HTMLElement>('.message-category')
    ).map((node) => node.textContent?.trim());
    expect(categories).toEqual(['分享', '消息']);
    expect(element.textContent).toContain('设备共享已接受');
    expect(element.textContent).toContain('服务端未知类型正文');
    expect(element.querySelector('time')?.textContent).toContain('08-28');
    expect(element.querySelector('.category-unread-badge')?.textContent)
      .toContain('分享 2');
  });

  it('distinguishes loading, retryable error, and empty states', async () => {
    service.items = [];
    service.hasLoaded = false;
    service.loading = true;
    createFixture();
    expect(
      fixture.nativeElement.querySelector('[data-testid="message-loading"]')
    ).not.toBeNull();

    fixture.destroy();
    service.loading = false;
    service.errorMessage = '消息服务暂时不可用，请稍后重试。';
    createFixture();
    const retry = fixture.nativeElement.querySelector(
      '[data-testid="message-error"] button'
    ) as HTMLButtonElement;
    expect(retry).not.toBeNull();
    retry.click();
    await vi.waitFor(() => expect(service.loadFirst).toHaveBeenCalled());

    fixture.destroy();
    service.errorMessage = null;
    service.hasLoaded = true;
    createFixture();
    expect(
      fixture.nativeElement.querySelector('[data-testid="message-empty"]')
    ).not.toBeNull();
  });

  it('loads detail and marks an unread message before displaying it as read', async () => {
    const item = message({ id: 'message-1', unread: true, readAt: null });
    service.items = [item];
    service.getMessage.mockResolvedValue(item);
    service.markRead.mockResolvedValue({ id: item.id, readAt: 1_777_000_000_000 });
    createFixture();

    await page.openMessage(item);

    expect(service.getMessage).toHaveBeenCalledWith(item.id);
    expect(service.markRead).toHaveBeenCalledWith(item.id);
    expect(service.getMessage.mock.invocationCallOrder[0]).toBeLessThan(
      service.markRead.mock.invocationCallOrder[0]
    );
    expect(page.detailItem).toMatchObject({
      id: item.id,
      unread: false,
      readAt: 1_777_000_000_000,
    });
  });

  it('opens the pushed business message id without requiring it in the list', async () => {
    const item = message({ id: 'pushed-message', unread: false, readAt: 100 });
    service.getMessage.mockResolvedValue(item);
    queryParamMap.next(convertToParamMap({ messageId: item.id }));
    createFixture();

    await vi.waitFor(() => {
      expect(service.getMessage).toHaveBeenCalledWith(item.id);
      expect(page.detailItem).toEqual(item);
    });
    expect(service.markRead).not.toHaveBeenCalled();
  });

  it('uses service-side snapshot semantics for mark all read', async () => {
    service.unreadTotal = 3;
    createFixture();

    await page.markAllRead();

    expect(service.markAllRead).toHaveBeenCalledOnce();
    expect(page.markingAllRead).toBe(false);
  });

  it('revalidates the authenticated message action and enters the sole confirmation flow without accepting', async () => {
    const invitationId = 'A'.repeat(22);
    const item = message({ type: 'share.invitation', unread: false, readAt: 100,
      action: { type: 'share_invitation', invitationId } });
    service.getMessage.mockResolvedValue(item);
    createFixture(); await page.openMessage(item);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const flow = TestBed.inject(DeviceV2ShareInvitationService);
    expect(page.detailItem).toEqual(item);
    expect(page.detailLoading).toBe(false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="message-invitation-action"]')).not.toBeNull();
    await page.openInvitation();
    expect(service.getMessage).toHaveBeenCalledTimes(2);
    expect(flow.stageDirected).toHaveBeenCalledWith(invitationId);
    expect(flow.accept).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/share-invitation');
  });

  it('blocks an action revoked after detail display rather than deriving permission from notification text', async () => {
    const item = message({ action: { type: 'share_invitation', invitationId: 'A'.repeat(22) } });
    createFixture(() => { page.detailItem = item; });
    service.getMessage.mockResolvedValue({ ...item, action: null });
    await page.openInvitation();
    expect(TestBed.inject(DeviceV2ShareInvitationService).stageDirected).not.toHaveBeenCalled();
    expect(page.detailError).toContain('已不可操作');
  });

  it('ignores duplicate clicks and a late action response after account change', async () => {
    const item = message({ action: { type: 'share_invitation', invitationId: 'A'.repeat(22) } });
    createFixture(() => { page.detailItem = item; });
    let resolve!: (value: MessageItem) => void;
    service.getMessage.mockReturnValue(new Promise(done => { resolve = done; }));
    const first = page.openInvitation(); await page.openInvitation();
    expect(service.getMessage).toHaveBeenCalledTimes(1);
    service.sessionEpoch++;
    resolve(item); await first;
    expect(TestBed.inject(DeviceV2ShareInvitationService).stageDirected).not.toHaveBeenCalled();
    expect(page.detailItem).toBeNull();
  });

  it('does not reopen a destroyed page from a late authenticated detail response', async () => {
    let resolve!: (value: MessageItem) => void;
    service.getMessage.mockReturnValue(new Promise(done => { resolve = done; }));
    createFixture(); const pending = page.openMessageById('later');
    fixture.destroy(); resolve(message({ id: 'later' })); await pending;
    expect(page.detailItem).toBeNull(); expect(service.markRead).not.toHaveBeenCalled();
  });

  it('completes refresh and disables infinite scroll at the final cursor', async () => {
    createFixture();
    const refreshTarget = {
      complete: vi.fn().mockResolvedValue(undefined),
    };
    await page.refreshMessages({ target: refreshTarget } as unknown as RefresherCustomEvent);
    expect(service.refresh).toHaveBeenCalledOnce();
    expect(refreshTarget.complete).toHaveBeenCalledOnce();

    service.hasMore = true;
    service.loadMore.mockImplementation(async () => {
      service.hasMore = false;
    });
    const infiniteTarget = {
      complete: vi.fn().mockResolvedValue(undefined),
      disabled: false,
    };
    await page.loadMoreMessages({
      target: infiniteTarget,
    } as unknown as InfiniteScrollCustomEvent);

    expect(service.loadMore).toHaveBeenCalledOnce();
    expect(infiniteTarget.complete).toHaveBeenCalledOnce();
    expect(infiniteTarget.disabled).toBe(true);
  });

  it('removes a stale 404 detail without retrying delete', async () => {
    const item = message({ id: 'missing-message' });
    service.items = [item];
    service.deleteMessage.mockImplementation(async () => {
      service.items = [];
      return null;
    });
    createFixture(() => {
      page.detailItem = item;
    });

    await page.deleteMessage(item);

    expect(service.deleteMessage).toHaveBeenCalledOnce();
    expect(page.detailItem).toBeNull();
    expect(page.actionError).toContain('已不可用');
  });

  it('shows a delete failure inside an open detail', async () => {
    const item = message({ id: 'detail-message' });
    service.items = [item];
    service.errorMessage = '消息服务暂时不可用，请稍后重试。';
    service.deleteMessage.mockRejectedValue(new Error('network failure'));
    createFixture(() => {
      page.detailItem = item;
    });

    await page.deleteMessage(item);

    expect(page.detailItem).toBe(item);
    expect(page.detailError).toBe(service.errorMessage);

    fixture.destroy();
    createFixture(() => {
      page.detailItem = item;
      page.detailError = service.errorMessage || '';
    });
    expect(fixture.nativeElement.textContent).toContain(service.errorMessage);
  });
});

describe('TabProfileComponent message badge', () => {
  it('initializes messages and hides zero while capping large unread counts', async () => {
    const messageService = {
      unreadTotal: 0,
      init: vi.fn().mockResolvedValue(undefined),
    };
    const profile = new TabProfileComponent(
      {} as never,
      {} as never,
      {} as never,
      { instant: (key: string) => key } as never,
      {} as never,
      messageService as never,
    );

    profile.ngOnInit();
    await Promise.resolve();
    expect(messageService.init).toHaveBeenCalledOnce();
    expect(profile.showUnreadMessageBadge).toBe(false);

    messageService.unreadTotal = 7;
    expect(profile.showUnreadMessageBadge).toBe(true);
    expect(profile.unreadMessageBadge).toBe('7');

    messageService.unreadTotal = 100;
    expect(profile.unreadMessageBadge).toBe('99+');
  });
});

function message(overrides: Partial<MessageItem> = {}): MessageItem {
  return {
    id: 'message-1',
    type: 'share.accepted',
    category: 'device_sharing',
    title: '设备共享已接受',
    body: '你的设备共享邀请已被接受。',
    createdAt: Date.UTC(2026, 7, 28, 12),
    visibleAt: Date.UTC(2026, 7, 28, 12),
    expiresAt: null,
    readAt: null,
    unread: true,
    ...overrides,
  };
}

function createMessageService() {
  return {
    sessionEpoch: 1,
    items: [] as MessageItem[],
    summary: { total: 0, categories: {}, beforeCursor: null },
    unreadTotal: 0,
    hasMore: false,
    hasLoaded: true,
    loading: false,
    loadingMore: false,
    errorMessage: null as string | null,
    init: vi.fn().mockResolvedValue(undefined),
    loadFirst: vi.fn().mockResolvedValue(undefined),
    loadMore: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn().mockResolvedValue(undefined),
    getMessage: vi.fn().mockResolvedValue(null),
    markRead: vi.fn().mockResolvedValue(null),
    markAllRead: vi.fn().mockResolvedValue(null),
    deleteMessage: vi.fn().mockResolvedValue(null),
  };
}
