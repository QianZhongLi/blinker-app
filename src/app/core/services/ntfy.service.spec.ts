import '@angular/compiler';
import {
  HttpClient,
  provideHttpClient,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { Ntfy, type NtfyMessage, type NtfyStatus } from 'capacitor-ntfy';
import { BehaviorSubject, Subject } from 'rxjs';

import { API } from '../../configs/api.config';
import { NTFY_CONFIG } from '../../configs/ntfy.config';
import { DataService } from './data.service';
import { AppVisibilityService } from './app-visibility.service';
import { NtfyService } from './ntfy.service';

vi.mock('@aparajita/capacitor-secure-storage', () => ({
  SecureStorage: {
    setKeyPrefix: vi.fn().mockResolvedValue(undefined),
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('capacitor-ntfy', () => ({
  Ntfy: {
    addListener: vi.fn(),
    getNotificationPermission: vi.fn(),
    requestNotificationPermission: vi.fn(),
    start: vi.fn(),
    getStatus: vi.fn(),
    stop: vi.fn(),
    getMessages: vi.fn(),
    clearMessages: vi.fn(),
    consumeNotificationAction: vi.fn(),
  },
}));

interface DataServiceDouble {
  auth: { accessToken: string; uuid?: string } | null;
  user: { id?: string };
  sessionEpoch: number;
  authDataChanged: Subject<void>;
  userDataLoader: BehaviorSubject<boolean>;
}

const connectedStatus: NtfyStatus = {
  state: 'connected',
  running: true,
  connected: true,
  batteryOptimizationsIgnored: false,
  notificationPermission: 'granted',
};

const credentials = {
  baseUrl: 'https://ntfy.example.test',
  username: 'subscriber',
  topic: 'private-topic',
  token: 'private-token',
};

describe('NtfyService backend installation', () => {
  let service: NtfyService;
  let httpTesting: HttpTestingController;
  let dataService: DataServiceDouble;
  let messageListener: ((message: NtfyMessage) => void) | null;
  let actionListener: (() => void) | null;
  let visibility: { active: BehaviorSubject<boolean> };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    messageListener = null;
    actionListener = null;
    visibility = { active: new BehaviorSubject(true) };
    dataService = {
      auth: { accessToken: 'access-token', uuid: 'account-a' },
      user: { id: 'account-a' },
      sessionEpoch: 1,
      authDataChanged: new Subject<void>(),
      userDataLoader: new BehaviorSubject(true),
    };

    vi.mocked(SecureStorage.setKeyPrefix).mockResolvedValue(undefined);
    vi.mocked(SecureStorage.get).mockResolvedValue(null);
    vi.mocked(SecureStorage.set).mockResolvedValue(undefined);
    vi.mocked(SecureStorage.remove).mockResolvedValue(true);
    vi.mocked(Ntfy.addListener).mockImplementation(async (event, listener) => {
      if (String(event) === 'messageReceived') messageListener = listener as unknown as (message: NtfyMessage) => void;
      if (event === 'notificationAction') actionListener = listener as () => void;
      return { remove: vi.fn().mockResolvedValue(undefined) } as PluginListenerHandle;
    });
    vi.mocked(Ntfy.getNotificationPermission).mockResolvedValue({ state: 'granted' });
    vi.mocked(Ntfy.requestNotificationPermission).mockResolvedValue({ state: 'granted' });
    vi.mocked(Ntfy.start).mockResolvedValue(connectedStatus);
    vi.mocked(Ntfy.getStatus).mockResolvedValue(connectedStatus);
    vi.mocked(Ntfy.stop).mockResolvedValue({
      ...connectedStatus,
      state: 'stopped',
      running: false,
      connected: false,
    });
    vi.mocked(Ntfy.getMessages).mockResolvedValue({ messages: [] });
    vi.mocked(Ntfy.clearMessages).mockResolvedValue(undefined);
    vi.mocked(Ntfy.consumeNotificationAction).mockResolvedValue({});

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: DataService, useValue: dataService },
        { provide: AppVisibilityService, useValue: visibility },
      ],
    });
    service = TestBed.inject(NtfyService);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    vi.useRealTimers();
    try {
      httpTesting.verify();
    } finally {
      TestBed.resetTestingModule();
      vi.restoreAllMocks();
    }
  });

  it('does nothing outside Android', async () => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue('web');

    await service.init();

    expect(SecureStorage.get).not.toHaveBeenCalled();
    expect(Ntfy.addListener).not.toHaveBeenCalled();
    expect(Ntfy.start).not.toHaveBeenCalled();
  });

  it.each(['granted', 'denied', 'unsupported'] as const)(
    'starts a subscription without requesting permission again when %s', async state => {
      vi.mocked(Ntfy.getNotificationPermission).mockResolvedValue({ state });
      // An unnecessary Activity request could wait indefinitely on a locked phone.
      vi.mocked(Ntfy.requestNotificationPermission).mockImplementation(() => new Promise(() => {}));
      const result = service.ensureInstallation(); await settle();
      const request = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      request.flush(installationEnvelope(200, request.request.body.installationId,
        'server-installation', 'active', credentials), noStoreResponse(200, 'OK'));
      await expect(result).resolves.toBe(true);
      expect(Ntfy.requestNotificationPermission).not.toHaveBeenCalled();
      expect(Ntfy.start).toHaveBeenCalledTimes(1);
    },
  );

  it('requests notification permission only for the initial prompt state', async () => {
    vi.mocked(Ntfy.getNotificationPermission).mockResolvedValue({ state: 'prompt' });
    vi.mocked(Ntfy.requestNotificationPermission).mockResolvedValue({ state: 'denied' });
    const result = service.ensureInstallation(); await settle();
    const request = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
    request.flush(installationEnvelope(200, request.request.body.installationId,
      'server-installation', 'active', credentials), noStoreResponse(200, 'OK'));
    await expect(result).resolves.toBe(true);
    expect(Ntfy.requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(Ntfy.start).toHaveBeenCalledTimes(1);
  });

  async function startWithStoredInstallation(): Promise<void> {
    vi.mocked(SecureStorage.get).mockImplementation(key => Promise.resolve(
      key === NTFY_CONFIG.secureStorageKey ? storedState(storedActiveInstallation(), []) : null,
    ));
    const started = service.init(); await settle();
    httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION).flush(
      installationEnvelope(200, 'client-installation', 'server-installation', 'active', credentials),
      noStoreResponse(200, 'OK'),
    );
    await started;
  }

  describe('native startup recovery', () => {
    async function activeResponse(result: Promise<unknown>): Promise<string> {
      await settle();
      const request = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      const id = request.request.body.installationId;
      request.flush(installationEnvelope(200, id, 'server-installation', 'active', credentials),
        noStoreResponse(200, 'OK'));
      await result;
      return id;
    }

    it('retries rejected native start with the same installation after a capped delay', async () => {
      vi.useFakeTimers();
      vi.mocked(Ntfy.start).mockRejectedValueOnce(new Error('synthetic native start failure'));
      const first = service.ensureInstallation();
      const id = await activeResponse(first);
      await expect(first).resolves.toBe(false);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(NTFY_CONFIG.maxRetryDelayMs - 1);
      expect(Ntfy.start).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      const retry = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      expect(retry.request.body.installationId).toBe(id);
      retry.flush(installationEnvelope(200, id, 'server-installation', 'active', credentials),
        noStoreResponse(200, 'OK'));
      await settle();
      expect(Ntfy.start).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does not register or prompt while initially in the background', async () => {
      visibility.active.next(false);
      await service.init();
      httpTesting.expectNone(() => true);
      expect(Ntfy.requestNotificationPermission).not.toHaveBeenCalled();
      expect(Ntfy.start).not.toHaveBeenCalled();
    });

    it('resumes a stopped native subscriber without a second login event', async () => {
      await startWithStoredInstallation();
      vi.mocked(Ntfy.start).mockClear();
      vi.mocked(Ntfy.stop).mockClear();
      vi.mocked(Ntfy.getStatus).mockResolvedValue({ ...connectedStatus, running: false,
        connected: false, state: 'stopped' });
      visibility.active.next(false);
      await settle();
      expect(Ntfy.stop).not.toHaveBeenCalled();
      visibility.active.next(true);
      await settle();
      const request = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      request.flush(installationEnvelope(200, 'client-installation', 'server-installation',
        'active', credentials), noStoreResponse(200, 'OK'));
      await settle();
      expect(Ntfy.getStatus).toHaveBeenCalledOnce();
      expect(Ntfy.start).toHaveBeenCalled();
    });

    it.each(['connected', 'reconnecting', 'waitingForNetwork'] as const)(
      'leaves the running native %s stream alone across background and foreground', async state => {
        await startWithStoredInstallation();
        vi.mocked(Ntfy.start).mockClear();
        vi.mocked(Ntfy.stop).mockClear();
        vi.mocked(Ntfy.getStatus).mockResolvedValue({ ...connectedStatus, state });
        visibility.active.next(false);
        visibility.active.next(true);
        await settle();
        expect(Ntfy.getStatus).toHaveBeenCalledOnce();
        expect(Ntfy.start).not.toHaveBeenCalled();
        expect(Ntfy.stop).not.toHaveBeenCalled();
        httpTesting.expectNone(() => true);
      },
    );

    it('defers a permission-pending start until foreground without dropping credentials', async () => {
      vi.useFakeTimers();
      let permission!: (value: { state: 'granted' }) => void;
      vi.mocked(Ntfy.getNotificationPermission).mockReturnValueOnce(
        new Promise(resolve => { permission = resolve; }),
      );
      const started = service.init(); await settle();
      const request = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      request.flush(installationEnvelope(200, request.request.body.installationId,
        'server-installation', 'active', credentials), noStoreResponse(200, 'OK'));
      await settle();
      visibility.active.next(false);
      permission({ state: 'granted' });
      await started;
      expect(Ntfy.start).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(vi.mocked(SecureStorage.set).mock.calls.at(-1)?.[1]).toMatchObject({
        current: { state: 'active', serverInstallationId: 'server-installation' },
      });
    });

    it('discards a held foreground status after logout', async () => {
      await startWithStoredInstallation();
      let status!: (value: NtfyStatus) => void;
      vi.mocked(Ntfy.getStatus).mockReturnValueOnce(new Promise(resolve => { status = resolve; }));
      visibility.active.next(false);
      visibility.active.next(true);
      await settle();
      expect(Ntfy.getStatus).toHaveBeenCalledOnce();
      dataService.sessionEpoch += 1;
      dataService.auth = null;
      dataService.authDataChanged.next();
      await settle();
      vi.mocked(Ntfy.start).mockClear();
      status({ ...connectedStatus, running: false, state: 'stopped' });
      await settle();
      httpTesting.expectNone(() => true);
      expect(Ntfy.start).not.toHaveBeenCalled();
    });

    it('pauses the registration retry burst until foreground', async () => {
      vi.useFakeTimers();
      const started = service.init(); await settle();
      const first = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      const id = first.request.body.installationId;
      first.flush({ errorCode: 'AILY_UNAVAILABLE' }, { status: 503, statusText: 'Unavailable' });
      await settle();
      visibility.active.next(false);
      await vi.advanceTimersByTimeAsync(NTFY_CONFIG.provisionRetryDelaysMs[0]);
      httpTesting.expectNone(() => true);
      await started;
      expect(Ntfy.start).toHaveBeenCalledTimes(0);
      expect(vi.getTimerCount()).toBe(0);
      visibility.active.next(true);
      await settle();
      const resumed = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      expect(resumed.request.body.installationId).toBe(id);
      resumed.flush(installationEnvelope(200, id, 'server-installation', 'active', credentials),
        noStoreResponse(200, 'OK'));
      await settle();
      expect(Ntfy.start).toHaveBeenCalledTimes(1);
    });

    it('retires a failed-start timer in background and resumes immediately in foreground', async () => {
      vi.useFakeTimers();
      vi.mocked(Ntfy.start).mockRejectedValueOnce(new Error('synthetic native start failure'));
      const id = await activeResponse(service.init());
      expect(vi.getTimerCount()).toBe(1);
      visibility.active.next(false);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      httpTesting.expectNone(() => true);
      expect(Ntfy.start).toHaveBeenCalledTimes(1);
      vi.mocked(Ntfy.getStatus).mockResolvedValue({ ...connectedStatus, running: false, state: 'stopped' });
      visibility.active.next(true);
      await settle();
      const request = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      expect(request.request.body.installationId).toBe(id);
      request.flush(installationEnvelope(200, id, 'server-installation', 'active', credentials),
        noStoreResponse(200, 'OK'));
      await settle();
      expect(Ntfy.start).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('keeps recovery after cached native start fails and registration is temporarily unavailable', async () => {
      vi.useFakeTimers();
      vi.mocked(SecureStorage.get).mockImplementation(key => Promise.resolve(
        key === NTFY_CONFIG.secureStorageKey ? storedState(storedActiveInstallation(), []) : null,
      ));
      vi.mocked(Ntfy.start).mockRejectedValue(new Error('synthetic native start failure'));
      const started = service.init(); await settle();
      for (let attempt = 0; attempt <= NTFY_CONFIG.provisionRetryDelaysMs.length; attempt += 1) {
        const request = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
        expect(request.request.body.installationId).toBe('client-installation');
        expect(request.request.headers.get('Idempotency-Key')).toBe('operation-key');
        request.flush({ errorCode: 'AILY_UNAVAILABLE' }, { status: 503, statusText: 'Unavailable' });
        await settle();
        if (attempt < NTFY_CONFIG.provisionRetryDelaysMs.length) {
          await vi.advanceTimersByTimeAsync(NTFY_CONFIG.provisionRetryDelaysMs[attempt]);
        }
      }
      await started;
      expect(vi.getTimerCount()).toBe(1);
      vi.mocked(Ntfy.start).mockResolvedValue(connectedStatus);
      await vi.advanceTimersByTimeAsync(NTFY_CONFIG.maxRetryDelayMs);
      const request = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      request.flush(installationEnvelope(200, 'client-installation', 'server-installation',
        'active', credentials), noStoreResponse(200, 'OK'));
      await settle();
      expect(Ntfy.start).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does not re-arm a failed native start after logout', async () => {
      vi.useFakeTimers();
      vi.mocked(Ntfy.start).mockRejectedValueOnce(new Error('synthetic native start failure'));
      await activeResponse(service.init());
      expect(vi.getTimerCount()).toBe(1);
      dataService.sessionEpoch += 1;
      dataService.auth = null;
      dataService.authDataChanged.next();
      await settle();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(vi.getTimerCount()).toBe(0);
      expect(Ntfy.start).toHaveBeenCalledTimes(1);
      httpTesting.expectNone(() => true);
    });

    it.each(['stopped', 'rejected'] as const)(
      'discards a stale %s status after same-session authentication already recovered the installation', async outcome => {
        await startWithStoredInstallation();
        vi.mocked(Ntfy.start).mockClear();
        vi.mocked(Ntfy.stop).mockClear();
        let release!: (value: NtfyStatus) => void;
        let reject!: (reason: Error) => void;
        vi.mocked(Ntfy.getStatus).mockReturnValueOnce(new Promise((resolve, fail) => {
          release = resolve;
          reject = fail;
        }));
        visibility.active.next(false);
        visibility.active.next(true);
        await settle();
        expect(Ntfy.getStatus).toHaveBeenCalledOnce();
        httpTesting.expectNone(() => true);

        const epoch = dataService.sessionEpoch;
        dataService.authDataChanged.next();
        await settle();
        const recovered = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
        expect(recovered.request.body.installationId).toBe('client-installation');
        expect(recovered.request.headers.get('Idempotency-Key')).toBe('operation-key');
        recovered.flush(installationEnvelope(200, 'client-installation', 'server-installation',
          'active', credentials), noStoreResponse(200, 'OK'));
        await settle();
        const state = service as unknown as { provisionInFlight: Promise<boolean> | null };
        await state.provisionInFlight;
        expect(state.provisionInFlight).toBeNull();
        expect(dataService.sessionEpoch).toBe(epoch);
        expect(Ntfy.start).toHaveBeenCalledTimes(2);

        if (outcome === 'stopped') {
          release({ ...connectedStatus, running: false, connected: false, state: 'stopped' });
        } else {
          reject(new Error('synthetic delayed status failure'));
        }
        await settle();
        // Drain an unexpected request too, so the old-source failure reports the full race.
        const duplicates = httpTesting.match(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
        for (const request of duplicates) {
          request.flush(installationEnvelope(200, 'client-installation', 'server-installation',
            'active', credentials), noStoreResponse(200, 'OK'));
        }
        await settle();
        expect({ post: 1 + duplicates.length, start: vi.mocked(Ntfy.start).mock.calls.length,
          status: vi.mocked(Ntfy.getStatus).mock.calls.length, stop: vi.mocked(Ntfy.stop).mock.calls.length,
        }).toEqual({ post: 1, start: 2, status: 1, stop: 0 });
      },
    );

    it('does not use a status result delivered after another pause', async () => {
      await startWithStoredInstallation();
      let status!: (value: NtfyStatus) => void;
      vi.mocked(Ntfy.getStatus).mockReturnValueOnce(new Promise(resolve => { status = resolve; }));
      visibility.active.next(false);
      visibility.active.next(true);
      await settle();
      expect(Ntfy.getStatus).toHaveBeenCalledOnce();
      visibility.active.next(false);
      vi.mocked(Ntfy.start).mockClear();
      status({ ...connectedStatus, running: false, state: 'stopped' });
      await settle();
      httpTesting.expectNone(() => true);
      expect(Ntfy.start).toHaveBeenCalledTimes(0);
    });

    it('recovers a failed foreground status read through the normal registration path', async () => {
      await startWithStoredInstallation();
      vi.mocked(Ntfy.start).mockClear();
      vi.mocked(Ntfy.getStatus).mockRejectedValueOnce(new Error('synthetic status read failure'));
      visibility.active.next(false);
      visibility.active.next(true);
      await settle();
      const request = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      request.flush(installationEnvelope(200, 'client-installation', 'server-installation',
        'active', credentials), noStoreResponse(200, 'OK'));
      await settle();
      expect(Ntfy.start).toHaveBeenCalledTimes(2);
    });
  });

  it('consumes a cold-start tap then routes warm taps independently of received-message deduplication', async () => {
    const tapped = message('transport-1', { sequence_id: 'message-1', click: 'https://untrusted.invalid' });
    vi.mocked(Ntfy.consumeNotificationAction).mockResolvedValueOnce({ message: tapped });
    const actions: string[] = [], received: string[] = [];
    service.notificationActions$.subscribe(id => actions.push(id));
    service.messageIds$.subscribe(id => received.push(id));
    await startWithStoredInstallation();
    expect(actions).toEqual(['message-1']);
    messageListener?.(tapped);
    vi.mocked(Ntfy.consumeNotificationAction).mockResolvedValueOnce({ message: tapped });
    actionListener?.(); await settle();
    expect(actions).toEqual(['message-1', 'message-1']);
    expect(received).toEqual(['message-1']);
  });

  it.each(['before-init', 'during-init', 'after-init'] as const)(
    'keeps an account-ready cold-start tap when user data arrives %s', async phase => {
      vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
      const actualData = new DataService();
      service = new NtfyService(TestBed.inject(HttpClient), actualData,
        visibility as AppVisibilityService);
      const ready = () => {
        actualData.loadGatewayUser({
          id: 'account-a', email: 'account@example.test', nickname: 'Account',
          phone: null, avatar: null, subscription_plan: null, permissions: [],
          rbac_permissions: [], entitlements: { enabled: true, limit: 0 },
        });
      };
      let releaseStorage!: () => void;
      const storageBarrier = new Promise<void>(resolve => { releaseStorage = resolve; });
      vi.mocked(SecureStorage.get).mockImplementation(async key => {
        if (key === 'session') return {
          accessToken: 'email-access-token', refreshToken: 'email-refresh-token', tokenType: 'Bearer',
        };
        if (phase === 'during-init') await storageBarrier;
        return key === NTFY_CONFIG.secureStorageKey
          ? storedState(storedActiveInstallation(), []) : null;
      });
      vi.mocked(Ntfy.consumeNotificationAction).mockResolvedValueOnce({
        message: message('startup', { sequence_id: 'cold-start-message' }),
      });
      const actions: string[] = [];
      service.notificationActions$.subscribe(id => actions.push(id));
      await actualData.init();
      expect(actualData.auth?.uuid).toBeUndefined();
      if (phase === 'before-init') ready();
      const started = service.init();
      await settle();
      if (phase === 'during-init') { ready(); releaseStorage(); }
      if (phase === 'after-init') {
        await started;
        expect(actions).toEqual([]);
        ready();
      }
      await settle();
      const requests = httpTesting.match(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      for (const request of requests) request.flush(
        installationEnvelope(200, 'client-installation', 'server-installation', 'active', credentials),
        noStoreResponse(200, 'OK'),
      );
      await started;
      await settle();
      expect(requests).toHaveLength(1);
      expect(actions).toEqual(['cold-start-message']);
      expect(Ntfy.consumeNotificationAction).toHaveBeenCalledTimes(1);
      const epoch = actualData.sessionEpoch;
      vi.mocked(Ntfy.stop).mockClear();
      await actualData.replaceAuthData(actualData.auth!, {
        accessToken: 'refreshed-access', refreshToken: 'refreshed-refresh', tokenType: 'Bearer',
      });
      await settle();
      for (const request of httpTesting.match(API.NOTIFICATION_INSTALLATIONS.COLLECTION)) {
        request.flush(installationEnvelope(200, 'client-installation', 'server-installation',
          'active', credentials), noStoreResponse(200, 'OK'));
      }
      await settle();
      expect(actualData.sessionEpoch).toBe(epoch);
      expect(Ntfy.stop).not.toHaveBeenCalled();
      expect(actions).toEqual(['cold-start-message']);
    },
  );

  it('discards an account-ready deferred tap after logout and same-account login', async () => {
    dataService.auth = { accessToken: 'email-access-token' };
    dataService.user = {};
    dataService.userDataLoader.next(false);
    vi.mocked(SecureStorage.get).mockResolvedValue(storedState(storedActiveInstallation(), []));
    vi.mocked(Ntfy.consumeNotificationAction).mockResolvedValueOnce({
      message: message('startup', { sequence_id: 'retired-message' }),
    });
    const actions: string[] = [];
    service.notificationActions$.subscribe(id => actions.push(id));
    await service.init();
    dataService.sessionEpoch += 1;
    dataService.auth = null;
    dataService.userDataLoader.next(false);
    dataService.authDataChanged.next();
    await settle();
    dataService.sessionEpoch += 1;
    dataService.auth = { accessToken: 'new-email-access-token' };
    dataService.userDataLoader.next(false);
    dataService.authDataChanged.next();
    dataService.user = { id: 'account-a' };
    dataService.userDataLoader.next(false);
    dataService.userDataLoader.next(true);
    await settle();
    for (const request of httpTesting.match(() => true)) {
      request.flush({ errorCode: 'AUTH_FORBIDDEN' }, { status: 403, statusText: 'Forbidden' });
    }
    await settle();
    expect(actions).toEqual([]);
  });

  it.each(['other-owner', 'other-topic', 'retired-record', 'replaced-record'] as const)(
    'rejects an account-ready deferred tap for %s', async mismatch => {
      dataService.auth = { accessToken: 'email-access-token' };
      dataService.user = {};
      dataService.userDataLoader.next(false);
      const record = storedActiveInstallation();
      if (mismatch === 'other-owner') record.ownerAccountId = 'account-b';
      vi.mocked(SecureStorage.get).mockResolvedValue(storedState(record, []));
      const tapped = message('startup', { sequence_id: 'not-current' });
      if (mismatch === 'other-topic') tapped.topic = 'another-topic';
      vi.mocked(Ntfy.consumeNotificationAction).mockResolvedValueOnce({ message: tapped });
      const actions: string[] = [];
      service.notificationActions$.subscribe(id => actions.push(id));
      await service.init();
      if (mismatch === 'retired-record') (service as any).storedInstallation.state = 'revoke_pending';
      if (mismatch === 'replaced-record') (service as any).storedInstallation.serverInstallationId = 'new-installation';
      dataService.user = { id: 'account-a' };
      dataService.userDataLoader.next(true);
      await settle();
      for (const request of httpTesting.match(() => true)) {
        request.flush({ errorCode: 'AUTH_FORBIDDEN' }, { status: 403, statusText: 'Forbidden' });
      }
      await settle();
      expect(actions).toEqual([]);
    },
  );

  it('ignores consumed taps for another topic, invalid business IDs, or a changed account session', async () => {
    const actions: string[] = [];
    service.notificationActions$.subscribe(id => actions.push(id));
    await startWithStoredInstallation();
    for (const invalid of [
      { ...message('t', { sequence_id: 'm' }), topic: 'another-installation' },
      message('t', { sequence_id: 'bad\nmessage' }),
      message('t', { click: 'diandeng://share/' + 'A'.repeat(43) }),
    ]) {
      vi.mocked(Ntfy.consumeNotificationAction).mockResolvedValueOnce({ message: invalid });
      actionListener?.(); await settle();
    }
    let release!: (value: { message: NtfyMessage }) => void;
    vi.mocked(Ntfy.consumeNotificationAction).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    actionListener?.();
    dataService.sessionEpoch += 1;
    dataService.auth = { accessToken: 'another-token', uuid: 'account-b' };
    release({ message: message('t', { sequence_id: 'old-account' }) }); await settle();
    expect(actions).toEqual([]);
  });

  it('does not route a tap from a retired installation or while logged out', async () => {
    const actions: string[] = [];
    service.notificationActions$.subscribe(id => actions.push(id));
    await startWithStoredInstallation();
    (service as any).storedInstallation.state = 'revoke_pending';
    vi.mocked(Ntfy.consumeNotificationAction).mockResolvedValue({ message: message('t', { sequence_id: 'm' }) });
    actionListener?.(); await settle();
    (service as any).storedInstallation.state = 'active';
    dataService.auth = null;
    actionListener?.(); await settle();
    expect(actions).toEqual([]);
  });

  it('replays a provisioning POST with the same body and key, then starts server credentials', async () => {
    vi.useFakeTimers();
    const result = service.ensureInstallation();
    await settle();

    const first = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
    const firstBody = first.request.body;
    const firstKey = first.request.headers.get('Idempotency-Key');
    expect(first.request.method).toBe('POST');
    expect(firstBody).toEqual({
      installationId: expect.any(String),
      platform: 'android',
    });
    expect(firstKey).toEqual(expect.any(String));
    first.flush(
      installationEnvelope(202, firstBody.installationId, 'server-installation', 'provisioning'),
      noStoreResponse(202, 'Accepted'),
    );

    await settle();
    await vi.advanceTimersByTimeAsync(NTFY_CONFIG.provisionRetryDelaysMs[0]);
    await settle();
    const replay = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
    expect(replay.request.body).toEqual(firstBody);
    expect(replay.request.headers.get('Idempotency-Key')).toBe(firstKey);
    replay.flush(
      installationEnvelope(200, firstBody.installationId, 'server-installation', 'active', credentials),
      noStoreResponse(200, 'OK'),
    );

    await expect(result).resolves.toBe(true);
    expect(Ntfy.start).toHaveBeenCalledWith(expect.objectContaining({
      baseUrl: credentials.baseUrl,
      username: credentials.username,
      topics: [credentials.topic],
      token: credentials.token,
      autoStartOnBoot: true,
      foregroundText: NTFY_CONFIG.foregroundText,
    }));
    const saved = vi.mocked(SecureStorage.set).mock.calls.at(-1)?.[1];
    expect(saved).toMatchObject({
      version: 2,
      current: {
        ownerAccountId: 'account-a',
        installationId: firstBody.installationId,
        idempotencyKey: firstKey,
        serverInstallationId: 'server-installation',
        state: 'active',
        ntfy: credentials,
      },
      pendingCleanup: [],
    });
  });

  async function exhaustRegistration(status: 202 | 503 | 0, beforeLastResponse?: () => void) {
    const started = service.init();
    await settle();
    let installationId = '', idempotencyKey: string | null = null;
    for (let attempt = 0; attempt <= NTFY_CONFIG.provisionRetryDelaysMs.length; attempt += 1) {
      const request = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      if (attempt === 0) {
        installationId = request.request.body.installationId;
        idempotencyKey = request.request.headers.get('Idempotency-Key');
      }
      expect(request.request.body).toEqual({ installationId, platform: 'android' });
      expect(request.request.headers.get('Idempotency-Key')).toBe(idempotencyKey);
      if (attempt === NTFY_CONFIG.provisionRetryDelaysMs.length) beforeLastResponse?.();
      if (status === 202) {
        request.flush(installationEnvelope(202, installationId, 'server-installation', 'provisioning'),
          noStoreResponse(202, 'Accepted'));
      } else if (status === 0) {
        request.error(new ProgressEvent('error'));
      } else {
        request.flush({ errorCode: 'AILY_UNAVAILABLE' }, { status: 503, statusText: 'Unavailable' });
      }
      await settle();
      if (attempt < NTFY_CONFIG.provisionRetryDelaysMs.length) {
        await vi.advanceTimersByTimeAsync(NTFY_CONFIG.provisionRetryDelaysMs[attempt]);
        await settle();
      }
    }
    await started;
    expect(Ntfy.start).not.toHaveBeenCalled();
    return { installationId, idempotencyKey };
  }

  it.each([202, 503, 0] as const)(
    'recovers after five %s responses without another account or network event', async status => {
      vi.useFakeTimers();
      const original = await exhaustRegistration(status);
      await vi.advanceTimersByTimeAsync(NTFY_CONFIG.maxRetryDelayMs - 1);
      httpTesting.expectNone(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      await vi.advanceTimersByTimeAsync(1);
      const retry = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      expect(retry.request.body).toEqual({ installationId: original.installationId, platform: 'android' });
      expect(retry.request.headers.get('Idempotency-Key')).toBe(original.idempotencyKey);
      retry.flush(installationEnvelope(200, original.installationId, 'server-installation', 'active', credentials),
        noStoreResponse(200, 'OK'));
      await settle();
      expect(Ntfy.start).toHaveBeenCalledTimes(1);
      expect(Ntfy.requestNotificationPermission).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(120_000);
      httpTesting.expectNone(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('merges two recovery triggers and retires the pending wakeup before a held request', async () => {
    vi.useFakeTimers();
    const original = await exhaustRegistration(202);
    const first = service.ensureInstallation();
    const second = service.ensureInstallation();
    expect(second).toBe(first);
    await settle();
    const retry = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
    expect(retry.request.body.installationId).toBe(original.installationId);
    expect(retry.request.headers.get('Idempotency-Key')).toBe(original.idempotencyKey);
    await vi.advanceTimersByTimeAsync(60_000);
    httpTesting.expectNone(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
    retry.flush(installationEnvelope(200, original.installationId, 'server-installation', 'active', credentials),
      noStoreResponse(200, 'OK'));
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(Ntfy.start).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([400, 401, 403, 404, 422])('stops background registration after permanent HTTP %s', async status => {
    vi.useFakeTimers();
    await exhaustRegistration(503);
    await vi.advanceTimersByTimeAsync(NTFY_CONFIG.maxRetryDelayMs);
    httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION).flush(
      { errorCode: 'AUTH_FORBIDDEN' }, { status, statusText: 'Rejected' },
    );
    await settle();
    await vi.advanceTimersByTimeAsync(120_000);
    httpTesting.expectNone(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
    expect(Ntfy.start).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retires an exhausted registration timer on logout', async () => {
    vi.useFakeTimers();
    const original = await exhaustRegistration(202);
    dataService.sessionEpoch += 1;
    dataService.auth = null;
    dataService.authDataChanged.next();
    await settle();
    await vi.advanceTimersByTimeAsync(120_000);
    httpTesting.expectNone(() => true);
    expect(vi.getTimerCount()).toBe(0);
    expect(vi.mocked(SecureStorage.set).mock.calls.at(-1)?.[1]).toMatchObject({
      current: null,
      pendingCleanup: [expect.objectContaining({ ownerAccountId: 'account-a', ...original })],
    });
    expect(Ntfy.start).not.toHaveBeenCalled();
  });

  it('does not let an old account timer register or overwrite the new account', async () => {
    vi.useFakeTimers();
    const original = await exhaustRegistration(202);
    dataService.sessionEpoch += 1;
    dataService.auth = { accessToken: 'account-b-token', uuid: 'account-b' };
    dataService.user = { id: 'account-b' };
    dataService.authDataChanged.next();
    await settle();
    const replacement = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
    expect(replacement.request.body.installationId).not.toBe(original.installationId);
    expect(replacement.request.headers.get('Idempotency-Key')).not.toBe(original.idempotencyKey);
    replacement.flush(installationEnvelope(200, replacement.request.body.installationId,
      'server-b', 'active', credentials), noStoreResponse(200, 'OK'));
    await settle();
    await vi.advanceTimersByTimeAsync(120_000);
    httpTesting.expectNone(() => true);
    expect(vi.getTimerCount()).toBe(0);
    expect(Ntfy.start).toHaveBeenCalledTimes(1);
    expect(vi.mocked(SecureStorage.set).mock.calls.at(-1)?.[1]).toMatchObject({
      current: { ownerAccountId: 'account-b', serverInstallationId: 'server-b', state: 'active' },
      pendingCleanup: [expect.objectContaining({ ownerAccountId: 'account-a', ...original })],
    });
  });

  it('does not bypass failed cleanup with an old timer after same-account epoch replacement', async () => {
    vi.useFakeTimers();
    await exhaustRegistration(202);
    dataService.sessionEpoch += 1;
    dataService.authDataChanged.next();
    await settle();
    const cleanup = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.DETAIL('server-installation'));
    expect(cleanup.request.method).toBe('DELETE');
    await vi.advanceTimersByTimeAsync(60_000);
    httpTesting.expectNone(() => true);
    cleanup.flush({ errorCode: 'AUTH_FORBIDDEN' }, { status: 403, statusText: 'Forbidden' });
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    httpTesting.expectNone(() => true);
    expect(vi.getTimerCount()).toBe(0);
    expect(Ntfy.start).not.toHaveBeenCalled();
  });

  it('does not re-arm recovery when revoke retires the last in-flight provisioning response', async () => {
    vi.useFakeTimers();
    let revoked!: Promise<boolean>;
    const original = await exhaustRegistration(202, () => { revoked = service.revoke(); });
    await settle();
    const cleanup = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.DETAIL('server-installation'));
    expect(cleanup.request.method).toBe('DELETE');
    cleanup.flush(installationEnvelope(200, original.installationId, 'server-installation', 'revoked'),
      noStoreResponse(200, 'OK'));
    await expect(revoked).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    httpTesting.expectNone(() => true);
    expect(vi.getTimerCount()).toBe(0);
    expect(Ntfy.start).not.toHaveBeenCalled();
  });

  it('rotates both client identifiers after a 409 conflict', async () => {
    const result = service.ensureInstallation();
    await settle();

    const first = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
    const firstId = first.request.body.installationId;
    const firstKey = first.request.headers.get('Idempotency-Key');
    first.flush(
      {
        status: 409,
        errorCode: 'NOTIFICATION_IDEMPOTENCY_CONFLICT',
        errorMessage: 'conflict',
        data: null,
      },
      { status: 409, statusText: 'Conflict' },
    );

    await settle();
    const replacement = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
    expect(replacement.request.body.installationId).not.toBe(firstId);
    expect(replacement.request.headers.get('Idempotency-Key')).not.toBe(firstKey);
    replacement.flush(
      installationEnvelope(
        201,
        replacement.request.body.installationId,
        'replacement-server-id',
        'active',
        credentials,
      ),
      noStoreResponse(201, 'Created'),
    );

    await expect(result).resolves.toBe(true);
  });

  it('preserves a different-account cleanup handle while provisioning current credentials', async () => {
    vi.mocked(SecureStorage.get).mockResolvedValue({
      ...storedActiveInstallation(),
      ownerAccountId: 'account-b',
    });
    const result = service.ensureInstallation();
    await settle();

    const request = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
    expect(request.request.body.installationId).not.toBe('client-installation');
    expect(request.request.headers.get('Idempotency-Key')).not.toBe('operation-key');
    request.flush(
      installationEnvelope(
        201,
        request.request.body.installationId,
        'new-account-server-id',
        'active',
        credentials,
      ),
      noStoreResponse(201, 'Created'),
    );

    await expect(result).resolves.toBe(true);
    expect(Ntfy.stop).toHaveBeenCalled();
    expect(Ntfy.clearMessages).toHaveBeenCalled();
    const saved = vi.mocked(SecureStorage.set).mock.calls.at(-1)?.[1];
    expect(saved).toMatchObject({
      version: 2,
      current: {
        ownerAccountId: 'account-a',
        serverInstallationId: 'new-account-server-id',
        ntfy: credentials,
      },
      pendingCleanup: [{
        ownerAccountId: 'account-b',
        installationId: 'client-installation',
        idempotencyKey: 'operation-key',
        serverInstallationId: 'server-installation',
      }],
    });
  });

  it('preserves the server id from a stale old-account POST before provisioning the new account', async () => {
    const init = service.init();
    await settle();

    const accountARequest = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.COLLECTION,
    );
    dataService.sessionEpoch += 1;
    dataService.auth = { accessToken: 'account-b-token' };
    dataService.authDataChanged.next();

    accountARequest.flush(
      installationEnvelope(
        201,
        accountARequest.request.body.installationId,
        'account-a-server-id',
        'active',
        credentials,
      ),
      noStoreResponse(201, 'Created'),
    );
    await init;
    await settle();

    expect(Ntfy.start).not.toHaveBeenCalled();
    httpTesting.expectNone(API.NOTIFICATION_INSTALLATIONS.COLLECTION);

    dataService.userDataLoader.next(false);
    dataService.user = { id: 'account-b' };
    dataService.userDataLoader.next(true);
    await settle();

    const accountBRequest = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.COLLECTION,
    );
    expect(accountBRequest.request.body.installationId).not.toBe(
      accountARequest.request.body.installationId,
    );
    const accountBCredentials = {
      ...credentials,
      username: 'account-b-subscriber',
      topic: 'account-b-topic',
      token: 'account-b-token',
    };
    accountBRequest.flush(
      installationEnvelope(
        201,
        accountBRequest.request.body.installationId,
        'account-b-server-id',
        'active',
        accountBCredentials,
      ),
      noStoreResponse(201, 'Created'),
    );
    await settle();

    expect(Ntfy.start).toHaveBeenCalledTimes(1);
    expect(Ntfy.start).toHaveBeenCalledWith(expect.objectContaining({
      username: accountBCredentials.username,
      topics: [accountBCredentials.topic],
      token: accountBCredentials.token,
    }));
    expect(vi.mocked(SecureStorage.set).mock.calls.at(-1)?.[1]).toMatchObject({
      version: 2,
      current: {
        ownerAccountId: 'account-b',
        serverInstallationId: 'account-b-server-id',
        state: 'active',
        ntfy: accountBCredentials,
      },
      pendingCleanup: [{
        ownerAccountId: 'account-a',
        installationId: accountARequest.request.body.installationId,
        idempotencyKey: accountARequest.request.headers.get('Idempotency-Key'),
        serverInstallationId: 'account-a-server-id',
      }],
    });
  });

  it('keeps account A pending after forced expiry while account B provisions normally', async () => {
    vi.mocked(SecureStorage.get).mockResolvedValue(storedActiveInstallation());
    const init = service.init();
    await settle();

    const accountAReplay = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.COLLECTION,
    );
    accountAReplay.flush(
      installationEnvelope(
        200,
        'client-installation',
        'server-installation',
        'active',
        credentials,
      ),
      noStoreResponse(200, 'OK'),
    );
    await init;

    dataService.sessionEpoch += 1;
    dataService.auth = null;
    dataService.authDataChanged.next();
    await settle();

    dataService.sessionEpoch += 1;
    dataService.auth = {
      accessToken: 'account-b-access-token',
      uuid: 'account-b',
    };
    dataService.user = { id: 'account-b' };
    dataService.authDataChanged.next();
    await settle();

    httpTesting.expectNone(
      API.NOTIFICATION_INSTALLATIONS.DETAIL('server-installation'),
    );
    const accountBPost = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.COLLECTION,
    );
    const accountBCredentials = {
      ...credentials,
      username: 'account-b-subscriber',
      topic: 'account-b-topic',
      token: 'account-b-token',
    };
    accountBPost.flush(
      installationEnvelope(
        201,
        accountBPost.request.body.installationId,
        'account-b-server-id',
        'active',
        accountBCredentials,
      ),
      noStoreResponse(201, 'Created'),
    );
    await settle();

    expect(vi.mocked(SecureStorage.set).mock.calls.at(-1)?.[1]).toMatchObject({
      version: 2,
      current: {
        ownerAccountId: 'account-b',
        serverInstallationId: 'account-b-server-id',
        ntfy: accountBCredentials,
      },
      pendingCleanup: [{
        ownerAccountId: 'account-a',
        installationId: 'client-installation',
        idempotencyKey: 'operation-key',
        serverInstallationId: 'server-installation',
      }],
    });
  });

  it('recovers a pending account A server id before deleting and reprovisioning', async () => {
    vi.mocked(SecureStorage.get).mockResolvedValue(storedState(null, [{
      ownerAccountId: 'account-a',
      installationId: 'orphan-client-installation',
      idempotencyKey: 'orphan-operation-key',
    }]));

    const result = service.ensureInstallation();
    await settle();
    const recoveryPost = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.COLLECTION,
    );
    expect(recoveryPost.request.body).toEqual({
      installationId: 'orphan-client-installation',
      platform: 'android',
    });
    expect(recoveryPost.request.headers.get('Idempotency-Key')).toBe(
      'orphan-operation-key',
    );
    recoveryPost.flush(
      installationEnvelope(
        202,
        'orphan-client-installation',
        'orphan-server-installation',
        'provisioning',
      ),
      noStoreResponse(202, 'Accepted'),
    );
    await settle();

    const cleanupDelete = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.DETAIL('orphan-server-installation'),
    );
    cleanupDelete.flush(
      installationEnvelope(
        200,
        'orphan-client-installation',
        'orphan-server-installation',
        'revoked',
      ),
      { status: 200, statusText: 'OK' },
    );
    await settle();

    const replacementPost = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.COLLECTION,
    );
    expect(replacementPost.request.body.installationId).not.toBe(
      'orphan-client-installation',
    );
    replacementPost.flush(
      installationEnvelope(
        201,
        replacementPost.request.body.installationId,
        'replacement-server-installation',
        'active',
        credentials,
      ),
      noStoreResponse(201, 'Created'),
    );

    await expect(result).resolves.toBe(true);
    expect(vi.mocked(SecureStorage.set).mock.calls.at(-1)?.[1]).toMatchObject({
      version: 2,
      current: {
        ownerAccountId: 'account-a',
        serverInstallationId: 'replacement-server-installation',
        ntfy: credentials,
      },
      pendingCleanup: [],
    });
  });

  it('blocks reprovisioning when owned cleanup fails and drops an already-revoked pending record', async () => {
    vi.mocked(SecureStorage.get).mockResolvedValue(storedState(null, [
      {
        ownerAccountId: 'account-a',
        installationId: 'already-revoked-client-installation',
        idempotencyKey: 'already-revoked-operation-key',
      },
      {
        ownerAccountId: 'account-a',
        installationId: 'blocked-client-installation',
        idempotencyKey: 'blocked-operation-key',
        serverInstallationId: 'blocked-server-installation',
      },
    ]));

    const result = service.ensureInstallation();
    await settle();
    const recoveryPost = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.COLLECTION,
    );
    expect(recoveryPost.request.body.installationId).toBe(
      'already-revoked-client-installation',
    );
    recoveryPost.flush(
      {
        status: 409,
        errorCode: 'NOTIFICATION_INSTALLATION_REVOKED',
        errorMessage: 'installation already revoked',
        data: null,
      },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();

    const cleanupDelete = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.DETAIL('blocked-server-installation'),
    );
    cleanupDelete.flush(
      {
        status: 403,
        errorCode: 'AUTH_FORBIDDEN',
        errorMessage: 'forbidden',
        data: null,
      },
      { status: 403, statusText: 'Forbidden' },
    );

    await expect(result).resolves.toBe(false);
    httpTesting.expectNone(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
    expect(vi.mocked(SecureStorage.set).mock.calls.at(-1)?.[1]).toEqual({
      version: 2,
      current: null,
      pendingCleanup: [{
        ownerAccountId: 'account-a',
        installationId: 'blocked-client-installation',
        idempotencyKey: 'blocked-operation-key',
        serverInstallationId: 'blocked-server-installation',
      }],
    });
  });

  it('emits only current-account exact-topic business IDs, ignoring stale sessions and transport IDs', async () => {
    vi.mocked(SecureStorage.get).mockImplementation(key => Promise.resolve(
      key === NTFY_CONFIG.secureStorageKey ? storedState(storedActiveInstallation(), []) : null,
    ));
    const ids: string[] = [];
    service.messageIds$.subscribe((id) => ids.push(id));
    const started = service.init(); await settle();
    httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION).flush(
      installationEnvelope(200, 'client-installation', 'server-installation', 'active', credentials),
      noStoreResponse(200, 'OK'),
    );
    await started;
    expect(messageListener).not.toBeNull();
    messageListener?.(message('transport-1', { sequence_id: 'message-1' }));
    messageListener?.(message('transport-2', { sequence_id: 'message-1' }));
    messageListener?.(message('transport-3', { sequence_id: 'message-2' }));
    messageListener?.(message('message-3', {}));
    messageListener?.({ ...message('transport-4', { sequence_id: 'wrong-topic' }), topic: 'another-installation' });
    messageListener?.(message('transport-5', { sequence_id: 'bad\nmessage' }));
    dataService.auth = { accessToken: 'another-token', uuid: 'account-b' };
    messageListener?.(message('transport-6', { sequence_id: 'old-account' }));
    dataService.auth = null;
    messageListener?.(message('transport-7', { sequence_id: 'logged-out' }));

    expect(ids).toEqual(['message-1', 'message-2']);
  });

  it('rejects multi-topic and path-bearing credentials rather than widening subscription scope', async () => {
    for (const invalid of [{ ...credentials, topic: 'private-topic,another-topic' },
      { ...credentials, topic: '*' }, { ...credentials, baseUrl: 'https://ntfy.example.test/other' },
      { ...credentials, token: 'token\nheader' }]) {
      const result = service.ensureInstallation(); await settle();
      const req = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
      req.flush(installationEnvelope(200, req.request.body.installationId, 'server-installation', 'active', invalid), noStoreResponse(200, 'OK'));
      await expect(result).resolves.toBe(false);
    }
    expect(Ntfy.start).not.toHaveBeenCalled();
  });

  it('replays DELETE for revoke_pending and removes the secure record after revoked', async () => {
    vi.useFakeTimers();
    vi.mocked(SecureStorage.get).mockImplementation((key) => Promise.resolve(
      key === NTFY_CONFIG.legacySecureStorageKey
        ? storedActiveInstallation()
        : null,
    ));
    const result = service.revoke();
    await settle();

    const first = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.DETAIL('server-installation'),
    );
    expect(first.request.method).toBe('DELETE');
    first.flush(
      installationEnvelope(202, 'client-installation', 'server-installation', 'revoke_pending'),
      { status: 202, statusText: 'Accepted' },
    );

    await settle();
    await vi.advanceTimersByTimeAsync(NTFY_CONFIG.revokeRetryDelaysMs[0]);
    await settle();
    const replay = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.DETAIL('server-installation'),
    );
    replay.flush(
      installationEnvelope(200, 'client-installation', 'server-installation', 'revoked'),
      { status: 200, statusText: 'OK' },
    );

    await expect(result).resolves.toBe(true);
    expect(Ntfy.stop).toHaveBeenCalled();
    expect(Ntfy.clearMessages).toHaveBeenCalled();
    expect(SecureStorage.remove).toHaveBeenCalledWith(
      NTFY_CONFIG.legacySecureStorageKey,
    );
    expect(SecureStorage.remove).toHaveBeenCalledWith(NTFY_CONFIG.secureStorageKey);
  });

  it.each([
    [
      'unavailable',
      { accessToken: 'access-token' },
      {},
    ],
    [
      'a different account',
      { accessToken: 'account-b-access-token', uuid: 'account-b' },
      { id: 'account-b' },
    ],
  ])('preserves the stored owner when the current account is %s', async (
    _description,
    auth,
    user,
  ) => {
    dataService.auth = auth;
    dataService.user = user;
    vi.mocked(SecureStorage.get).mockResolvedValue(storedActiveInstallation());

    const result = service.revoke();
    await settle();
    httpTesting.expectNone(
      API.NOTIFICATION_INSTALLATIONS.DETAIL('server-installation'),
    );
    httpTesting.expectNone(API.NOTIFICATION_INSTALLATIONS.COLLECTION);

    await expect(result).resolves.toBe(false);
    expect(vi.mocked(SecureStorage.set).mock.calls.at(-1)?.[1]).toEqual({
      version: 2,
      current: null,
      pendingCleanup: [{
        ownerAccountId: 'account-a',
        installationId: 'client-installation',
        idempotencyKey: 'operation-key',
        serverInstallationId: 'server-installation',
      }],
    });
  });

  it('moves an explicit revoke failure to pending cleanup without credentials', async () => {
    vi.mocked(SecureStorage.get).mockResolvedValue(storedActiveInstallation());

    const result = service.revoke();
    await settle();
    const request = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.DETAIL('server-installation'),
    );
    request.flush(
      {
        status: 403,
        errorCode: 'AUTH_FORBIDDEN',
        errorMessage: 'forbidden',
        data: null,
      },
      { status: 403, statusText: 'Forbidden' },
    );

    await expect(result).resolves.toBe(false);
    expect(vi.mocked(SecureStorage.set).mock.calls.at(-1)?.[1]).toEqual({
      version: 2,
      current: null,
      pendingCleanup: [{
        ownerAccountId: 'account-a',
        installationId: 'client-installation',
        idempotencyKey: 'operation-key',
        serverInstallationId: 'server-installation',
      }],
    });
  });

  it('waits for an old-account revoke before persisting the new account', async () => {
    vi.mocked(SecureStorage.get).mockResolvedValue(storedActiveInstallation());
    const revoke = service.revoke();
    await settle();

    const accountADelete = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.DETAIL('server-installation'),
    );
    dataService.sessionEpoch += 1;
    dataService.auth = {
      accessToken: 'account-b-access-token',
      uuid: 'account-b',
    };
    dataService.user = { id: 'account-b' };
    const provisionAccountB = service.ensureInstallation();
    await settle();
    httpTesting.expectNone(API.NOTIFICATION_INSTALLATIONS.COLLECTION);

    accountADelete.flush(
      installationEnvelope(
        200,
        'client-installation',
        'server-installation',
        'revoked',
      ),
      { status: 200, statusText: 'OK' },
    );
    await settle();

    const accountBPost = httpTesting.expectOne(
      API.NOTIFICATION_INSTALLATIONS.COLLECTION,
    );
    const accountBCredentials = {
      ...credentials,
      username: 'account-b-subscriber',
      topic: 'account-b-topic',
      token: 'account-b-token',
    };
    accountBPost.flush(
      installationEnvelope(
        201,
        accountBPost.request.body.installationId,
        'account-b-server-id',
        'active',
        accountBCredentials,
      ),
      noStoreResponse(201, 'Created'),
    );

    await expect(revoke).resolves.toBe(true);
    await expect(provisionAccountB).resolves.toBe(true);
    expect(vi.mocked(SecureStorage.set).mock.calls.at(-1)?.[1]).toMatchObject({
      version: 2,
      current: {
        ownerAccountId: 'account-b',
        serverInstallationId: 'account-b-server-id',
        state: 'active',
        ntfy: accountBCredentials,
      },
      pendingCleanup: [],
    });
  });

  it('does not accept active credentials without Cache-Control no-store', async () => {
    const result = service.ensureInstallation();
    await settle();
    const request = httpTesting.expectOne(API.NOTIFICATION_INSTALLATIONS.COLLECTION);
    request.flush(
      installationEnvelope(
        201,
        request.request.body.installationId,
        'server-installation',
        'active',
        credentials,
      ),
      { status: 201, statusText: 'Created' },
    );

    await expect(result).resolves.toBe(false);
    expect(Ntfy.start).not.toHaveBeenCalled();
  });
});

function installationEnvelope(
  status: number,
  installationId: string,
  serverId: string,
  state: 'provisioning' | 'active' | 'revoke_pending' | 'revoked',
  ntfy?: typeof credentials,
) {
  return {
    status,
    data: {
      installation: {
        id: serverId,
        installationId,
        platform: 'android',
        state,
      },
      ...(ntfy ? { ntfy } : {}),
    },
  };
}

function noStoreResponse(status: number, statusText: string) {
  return {
    status,
    statusText,
    headers: { 'Cache-Control': 'no-store' },
  };
}

function storedActiveInstallation() {
  return {
    version: 1,
    ownerAccountId: 'account-a',
    installationId: 'client-installation',
    idempotencyKey: 'operation-key',
    serverInstallationId: 'server-installation',
    state: 'active',
    ntfy: credentials,
  };
}

function storedState(
  current: ReturnType<typeof storedActiveInstallation> | null,
  pendingCleanup: Array<{
    ownerAccountId: string;
    installationId: string;
    idempotencyKey: string;
    serverInstallationId?: string;
  }>,
) {
  return {
    version: 2,
    current: current ? {
      ownerAccountId: current.ownerAccountId,
      installationId: current.installationId,
      idempotencyKey: current.idempotencyKey,
      serverInstallationId: current.serverInstallationId,
      state: current.state,
      ntfy: current.ntfy,
    } : null,
    pendingCleanup,
  };
}

function message(id: string, raw: Record<string, unknown>): NtfyMessage {
  return {
    id,
    time: 1,
    event: 'message',
    topic: 'private-topic',
    raw,
  };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 32; index += 1) await Promise.resolve();
}
