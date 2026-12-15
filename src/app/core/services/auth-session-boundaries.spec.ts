import { HTTP_INTERCEPTORS, HttpClient, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, TestRequest, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Capacitor } from '@capacitor/core';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { Wechat } from 'capacitor-wechat';
import { NavController } from '@ionic/angular/standalone';
import { API } from 'src/app/configs/api.config';
import { ServerInterceptor } from '../injectable/server.interceptor';
import { AuthService } from './auth.service';
import { AUTH_INVALIDATED_STORAGE_KEY, DataService } from './data.service';
import { NtfyService } from './ntfy.service';

vi.mock('@aparajita/capacitor-secure-storage', () => ({ SecureStorage: {
  setKeyPrefix: vi.fn(), get: vi.fn(), set: vi.fn(), remove: vi.fn(),
} }));
vi.mock('capacitor-wechat', () => ({ Wechat: { isInstalled: vi.fn(), login: vi.fn() } }));

describe('Normal Auth refresh and logout boundaries', () => {
  let auth: AuthService;
  let data: DataService;
  let http: HttpTestingController;
  let navigateRoot: ReturnType<typeof vi.fn>;
  let revoke: ReturnType<typeof vi.fn>;
  const original = { accessToken: 'fixture-old-access', refreshToken: 'fixture-old-refresh', tokenType: 'bearer' };
  const rotated = { access_token: 'fixture-rotated-access', refresh_token: 'fixture-rotated-refresh', token_type: 'bearer' };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(SecureStorage.setKeyPrefix).mockResolvedValue(undefined);
    vi.mocked(SecureStorage.get).mockResolvedValue(null);
    vi.mocked(SecureStorage.set).mockReset().mockResolvedValue(undefined);
    vi.mocked(SecureStorage.remove).mockReset().mockResolvedValue(undefined);
    vi.mocked(Wechat.isInstalled).mockResolvedValue({ value: true });
    vi.mocked(Wechat.login).mockReset().mockResolvedValue({ code: 'fixture-code', state: 'fixture-state' } as any);
    localStorage.clear();
    sessionStorage.clear();
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    // The real Angular HTTP chain terminates at HttpTestingController.
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('REAL_NETWORK_FORBIDDEN'); });
    vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => { throw new Error('REAL_NETWORK_FORBIDDEN'); });
    navigateRoot = vi.fn().mockResolvedValue(true);
    revoke = vi.fn().mockResolvedValue(true);
    TestBed.configureTestingModule({ providers: [
      DataService,
      { provide: NavController, useValue: { navigateRoot } },
      { provide: HTTP_INTERCEPTORS, useClass: ServerInterceptor, multi: true },
      provideHttpClient(withInterceptorsFromDi()),
      provideHttpClientTesting(),
    ] });
    data = TestBed.inject(DataService);
    http = TestBed.inject(HttpTestingController);
    auth = new AuthService(TestBed.inject(HttpClient), data,
      { navigateRoot } as unknown as NavController, { revoke } as unknown as NtfyService);
  });

  afterEach(() => {
    try {
      http.verify();
      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect(XMLHttpRequest.prototype.send).not.toHaveBeenCalled();
    } finally {
      TestBed.resetTestingModule();
      vi.restoreAllMocks();
    }
  });

  it('does not dispatch refresh without a session', async () => {
    await expect(auth.refreshSession()).resolves.toBeNull();
    http.expectNone(API.AUTH.REFRESH);
  });

  it('refreshes through the real interceptor and preserves account identity', async () => {
    await data.setAuthData({ ...original, uuid: 'fixture-user' });
    const epoch = data.sessionEpoch;
    const pending = auth.refreshSession();
    const request = http.expectOne(API.AUTH.REFRESH);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ refresh_token: original.refreshToken });
    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush({ status: 200, data: rotated });
    await expect(pending).resolves.toMatchObject({ accessToken: rotated.access_token, refreshToken: rotated.refresh_token });
    expect(data.auth).toMatchObject({ accessToken: rotated.access_token, uuid: 'fixture-user' });
    expect(data.sessionEpoch).toBe(epoch);
  });

  it.each(['incomplete', 'http-error'])('keeps current auth after %s direct refresh failure', async failure => {
    await data.setAuthData(original);
    const pending = auth.refreshSession();
    const request = http.expectOne(API.AUTH.REFRESH);
    if (failure === 'incomplete') request.flush({ status: 200, data: { access_token: 'fixture-incomplete' } });
    else request.flush({ errorCode: 'FIXTURE_REFRESH_REJECTED' }, { status: 401, statusText: 'Unauthorized' });
    await expect(pending).resolves.toBeNull();
    expect(data.auth).toMatchObject(original);
    expect(navigateRoot).not.toHaveBeenCalled();
    http.expectNone(API.AUTH.REFRESH);
  });

  it('rejects a late direct refresh after a different login', async () => {
    await data.setAuthData(original);
    const pending = auth.refreshSession();
    const request = http.expectOne(API.AUTH.REFRESH);
    const newer = { accessToken: 'fixture-new-login', refreshToken: 'fixture-new-refresh', tokenType: 'bearer' };
    await data.setAuthData(newer);
    request.flush({ status: 200, data: rotated });
    await expect(pending).resolves.toBeNull();
    expect(data.auth).toMatchObject(newer);
    expect(navigateRoot).not.toHaveBeenCalled();
  });

  it('clears locally when both notification revocation and server logout fail', async () => {
    await data.setAuthData(original);
    revoke.mockRejectedValue(new Error('synthetic revocation failure'));
    const pending = auth.logout();
    await Promise.resolve();
    const request = http.expectOne(API.AUTH.LOGOUT);
    request.flush({ errorCode: 'FIXTURE_UNAVAILABLE' }, { status: 503, statusText: 'Unavailable' });
    await pending;
    expect(data.auth).toBeNull();
    expect(localStorage.getItem(AUTH_INVALIDATED_STORAGE_KEY)).toBe('1');
    expect(navigateRoot).toHaveBeenCalledExactlyOnceWith('/login');
  });

  it('does not let an email login response resurrect a completed logout', async () => {
    await data.setAuthData(original);
    const login = auth.loginWithEmailCode('fixture@example.invalid', '123456');
    const loginRequest = http.expectOne(API.AUTH.EMAIL_LOGIN);
    const logout = auth.logout();
    await Promise.resolve();
    http.expectOne(API.AUTH.LOGOUT).flush({ status: 200, data: null });
    await logout;
    expect(data.auth).toBeNull();
    const logoutEpoch = data.sessionEpoch;
    expect(localStorage.getItem(AUTH_INVALIDATED_STORAGE_KEY)).toBe('1');
    loginRequest.flush({ status: 200, data: rotated });
    const result = await login;
    expect({ result, signedIn: data.auth !== null, epochUnchanged: data.sessionEpoch === logoutEpoch,
      invalidated: localStorage.getItem(AUTH_INVALIDATED_STORAGE_KEY) === '1' }).toEqual({
      result: false, signedIn: false, epochUnchanged: true, invalidated: true,
    });
  });

  it('rejects an old response after a same-token account switch', async () => {
    await data.setAuthData(original);
    const pending = auth.loginWithEmailCode('old@example.invalid', '123456');
    const request = http.expectOne(API.AUTH.EMAIL_LOGIN);
    await data.setAuthData({ ...original, uuid: 'fixture-new-account' });
    const epoch = data.sessionEpoch;
    request.flush({ status: 200, data: rotated });
    await expect(pending).resolves.toBe(false);
    expect(data.sessionEpoch).toBe(epoch);
    expect(data.auth).toMatchObject({ ...original, uuid: 'fixture-new-account' });
  });

  it('retires pending login before notification revocation finishes', async () => {
    let finish!: (value: boolean) => void;
    revoke.mockReturnValue(new Promise<boolean>(resolve => { finish = resolve; }));
    const pending = auth.loginWithEmailCode('fixture@example.invalid', '123456');
    const request = http.expectOne(API.AUTH.EMAIL_LOGIN);
    const logout = auth.logout();
    request.flush({ status: 200, data: rotated });
    const result = await pending;
    finish(true);
    await Promise.resolve();
    for (const unexpected of http.match(API.AUTH.LOGOUT)) unexpected.flush({ status: 200, data: null });
    await logout;
    expect(result).toBe(false);
    expect(data.auth).toBeNull();
  });

  it('retires an older login as soon as a newer login starts, before either commits', async () => {
    const older = auth.loginWithEmailCode('old@example.invalid', '123456');
    const oldRequest = http.expectOne(API.AUTH.EMAIL_LOGIN);
    const newer = auth.loginWithEmailCode('new@example.invalid', '123456');
    const newRequest = http.expectOne(API.AUTH.EMAIL_LOGIN);
    oldRequest.flush({ status: 200, data: rotated });
    const oldResult = await older;
    const oldInstalledAuth = data.auth !== null;
    newRequest.flush({ status: 200, data: rotated });
    await expect(newer).resolves.toBe(true);
    expect({ oldResult, oldInstalledAuth }).toEqual({ oldResult: false, oldInstalledAuth: false });
  });

  it('rejects a direct refresh from an earlier epoch even when both tokens are reused', async () => {
    await data.setAuthData(original);
    const pending = auth.refreshSession();
    const request = http.expectOne(API.AUTH.REFRESH);
    await data.removeAuthData();
    await data.setAuthData(original);
    request.flush({ status: 200, data: rotated });
    await expect(pending).resolves.toBeNull();
    expect(data.auth).toMatchObject(original);
  });

  const legacyCases = [
    ['password', API.AUTH.LOGIN, (service: AuthService) => service.login('fixture', 'fixture-password')],
    ['register', API.AUTH.REGISTER, (service: AuthService) => service.register('13800000000', '123456', 'fixture-password')],
    ['github', API.AUTH.GITHUB_LOGIN, (service: AuthService) => service.loginWithGithub()],
    ['web-wechat', API.AUTH.WECHAT_LOGIN, (service: AuthService) => service.loginWithWechat()],
  ] as const;

  it.each(legacyCases)('rejects late %s authentication after logout', async (_name, url, invoke) => {
    const pending = invoke(auth);
    const request = http.expectOne(candidate => candidate.url === url);
    await auth.logout();
    request.flush({ message: 1000, detail: { uuid: 'fixture-user', token: 'fixture-legacy' } });
    await expect(pending).resolves.toBe(false);
    expect(data.auth).toBeNull();
    expect(localStorage.getItem(AUTH_INVALIDATED_STORAGE_KEY)).toBe('1');
  });

  function nativeWechat() {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
  }

  async function flushWechatStart() {
    await Promise.resolve();
    http.expectOne(API.AUTH.WECHAT_MOBILE_START).flush({ status: 200, data: {
      login_id: 'fixture-login', app_id: 'fixture-app', state: 'fixture-state',
      scope: 'snsapi_userinfo', expires_in: 60,
    } });
    await Promise.resolve();
    await Promise.resolve();
  }

  it('keeps the normal native WeChat success path', async () => {
    nativeWechat();
    const pending = auth.loginWithWechat();
    await flushWechatStart();
    http.expectOne(API.AUTH.WECHAT_MOBILE_LOGIN).flush({ status: 200, data: rotated });
    await expect(pending).resolves.toBe(true);
    expect(data.auth?.accessToken).toBe(rotated.access_token);
  });

  it.each(['installed', 'start'])('stops retired native WeChat after the %s await', async phase => {
    nativeWechat();
    let installed!: (value: { value: boolean }) => void;
    if (phase === 'installed') {
      vi.mocked(Wechat.isInstalled).mockReturnValue(new Promise(resolve => { installed = resolve; }));
    }
    const pending = auth.loginWithWechat();
    await Promise.resolve();
    const start = phase === 'start' ? http.expectOne(API.AUTH.WECHAT_MOBILE_START) : null;
    await auth.logout();
    if (start) start.flush({ status: 200, data: {
      login_id: 'fixture-login', app_id: 'fixture-app', state: 'fixture-state',
      scope: 'snsapi_userinfo', expires_in: 60,
    } });
    else installed({ value: true });
    await new Promise(resolve => setTimeout(resolve, 0));
    const unexpected = http.match(() => true);
    for (const request of unexpected) request.flush({ status: 200, data: null });
    await expect(pending).resolves.toBe(false);
    expect(unexpected).toHaveLength(0);
    expect(Wechat.login).not.toHaveBeenCalled();
  });

  it('rejects a native WeChat response after an account switch', async () => {
    nativeWechat();
    const pending = auth.loginWithWechat();
    await flushWechatStart();
    const request = http.expectOne(API.AUTH.WECHAT_MOBILE_LOGIN);
    await data.setAuthData(original);
    request.flush({ status: 200, data: rotated });
    await expect(pending).resolves.toBe(false);
    expect(data.auth).toMatchObject(original);
  });

  it('stops native WeChat continuation when logout finishes during the SDK await', async () => {
    nativeWechat();
    let release!: (value: any) => void;
    vi.mocked(Wechat.login).mockReturnValue(new Promise(resolve => { release = resolve; }));
    const pending = auth.loginWithWechat();
    await flushWechatStart();
    await auth.logout();
    release({ code: 'fixture-code', state: 'fixture-state' });
    await Promise.resolve();
    // Drain an incorrect old-source dispatch, so the red case is not a timeout.
    const unexpected = http.match(API.AUTH.WECHAT_MOBILE_LOGIN);
    for (const request of unexpected) request.flush({ status: 200, data: rotated });
    const result = await pending;
    expect({ dispatches: unexpected.length, result, signedIn: data.auth !== null })
      .toEqual({ dispatches: 0, result: false, signedIn: false });
  });

  it('does not restore pending WeChat binding from a retired native error', async () => {
    nativeWechat();
    const pending = auth.loginWithWechat();
    await flushWechatStart();
    const request = http.expectOne(API.AUTH.WECHAT_MOBILE_LOGIN);
    await auth.logout();
    request.flush({ errorCode: 'AUTH_WECHAT_NOT_BOUND' }, { status: 409, statusText: 'Conflict' });
    await expect(pending).resolves.toBe(false);
    expect(auth.wechatNeedsBinding).toBe(false);
  });

  it('rechecks email success after its optional WeChat bind await', async () => {
    nativeWechat();
    const wechat = auth.loginWithWechat();
    await flushWechatStart();
    http.expectOne(API.AUTH.WECHAT_MOBILE_LOGIN).flush({ errorCode: 'AUTH_WECHAT_NOT_BOUND' },
      { status: 409, statusText: 'Conflict' });
    await expect(wechat).resolves.toBe(false);
    const pending = auth.loginWithEmailCode('fixture@example.invalid', '123456');
    http.expectOne(API.AUTH.EMAIL_LOGIN).flush({ status: 200, data: rotated });
    let bind: TestRequest | undefined;
    await vi.waitFor(() => {
      bind ??= http.match(API.AUTH.WECHAT_MOBILE_BIND)[0];
      expect(bind).toBeDefined();
    });
    const logout = auth.logout();
    await Promise.resolve();
    http.expectOne(API.AUTH.LOGOUT).flush({ status: 200, data: null });
    await logout;
    bind!.flush({ status: 200, data: { bound: true } });
    await expect(pending).resolves.toBe(false);
    expect(data.auth).toBeNull();
    expect(localStorage.getItem(AUTH_INVALIDATED_STORAGE_KEY)).toBe('1');
  });

  it('preserves the logout tombstone when a native login write completes late', async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    let finish!: () => void;
    let persisted: unknown = null;
    const write = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(SecureStorage.set).mockImplementation(async (_key, value) => {
      await write;
      persisted = structuredClone(value);
    });
    vi.mocked(SecureStorage.remove).mockImplementation(async () => { persisted = null; return true; });
    const pending = auth.loginWithEmailCode('fixture@example.invalid', '123456');
    http.expectOne(API.AUTH.EMAIL_LOGIN).flush({ status: 200, data: rotated });
    await vi.waitFor(() => expect(SecureStorage.set).toHaveBeenCalledOnce());
    const logout = auth.logout();
    await Promise.resolve();
    http.expectOne(API.AUTH.LOGOUT).flush({ status: 200, data: null });
    await logout;
    finish();
    await expect(pending).resolves.toBe(false);
    expect(data.auth).toBeNull();
    expect(persisted).toBeNull();
    expect(localStorage.getItem(AUTH_INVALIDATED_STORAGE_KEY)).toBe('1');
  });

  it.each(['complete', 'reject'])('serializes login persistence and recovers after the first write %s', async outcome => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    let finish!: () => void;
    let fail!: (error: Error) => void;
    let persisted: unknown = null;
    let writes = 0;
    const firstWrite = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
    vi.mocked(SecureStorage.set).mockImplementation(async (_key, value) => {
      writes += 1;
      if (writes === 1) await firstWrite;
      persisted = structuredClone(value);
    });
    const older = auth.loginWithEmailCode('old@example.invalid', '123456');
    http.expectOne(API.AUTH.EMAIL_LOGIN).flush({ status: 200, data: rotated });
    await vi.waitFor(() => expect(writes).toBe(1));
    const newer = auth.loginWithEmailCode('new@example.invalid', '123456');
    http.expectOne(API.AUTH.EMAIL_LOGIN).flush({ status: 200, data: rotated });
    await new Promise(resolve => setTimeout(resolve, 0));
    const overlapped = writes !== 1;
    if (outcome === 'reject') fail(new Error('synthetic storage rejection'));
    else finish();
    const results = await Promise.all([older, newer]);
    expect({ overlapped, results }).toEqual({ overlapped: false, results: [false, true] });
    expect(persisted).toMatchObject({ accessToken: rotated.access_token });
    expect(data.auth?.accessToken).toBe(rotated.access_token);
  });

  it('checks a queued login again before it can write after logout', async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    let finish!: () => void;
    let writes = 0;
    const firstWrite = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(SecureStorage.set).mockImplementation(async () => {
      if (++writes === 1) await firstWrite;
    });
    const older = auth.loginWithEmailCode('old@example.invalid', '123456');
    http.expectOne(API.AUTH.EMAIL_LOGIN).flush({ status: 200, data: rotated });
    await vi.waitFor(() => expect(writes).toBe(1));
    const newer = auth.loginWithEmailCode('new@example.invalid', '123456');
    http.expectOne(API.AUTH.EMAIL_LOGIN).flush({ status: 200, data: rotated });
    await new Promise(resolve => setTimeout(resolve, 0));
    const logout = auth.logout();
    await Promise.resolve();
    http.expectOne(API.AUTH.LOGOUT).flush({ status: 200, data: null });
    await logout;
    finish();
    const results = await Promise.all([older, newer]);
    expect({ results, writes }).toEqual({ results: [false, false], writes: 1 });
    expect(data.auth).toBeNull();
    expect(localStorage.getItem(AUTH_INVALIDATED_STORAGE_KEY)).toBe('1');
  });

  it.each(['complete', 'reject'])('serializes direct refresh persistence with login when refresh writes %s', async outcome => {
    await data.setAuthData(original);
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    let finish!: () => void;
    let fail!: (error: Error) => void;
    let writes = 0;
    let persisted: unknown = null;
    const firstWrite = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
    vi.mocked(SecureStorage.set).mockImplementation(async (_key, value) => {
      if (++writes === 1) await firstWrite;
      persisted = structuredClone(value);
    });
    const refresh = auth.refreshSession();
    http.expectOne(API.AUTH.REFRESH).flush({ status: 200, data: rotated });
    await vi.waitFor(() => expect(writes).toBe(1));
    const login = auth.loginWithEmailCode('fixture@example.invalid', '123456');
    http.expectOne(API.AUTH.EMAIL_LOGIN).flush({ status: 200, data: rotated });
    await new Promise(resolve => setTimeout(resolve, 0));
    const overlapped = writes !== 1;
    if (outcome === 'reject') fail(new Error('synthetic storage rejection'));
    else finish();
    await refresh;
    await expect(login).resolves.toBe(true);
    expect(overlapped).toBe(false);
    expect(data.auth?.accessToken).toBe(rotated.access_token);
    expect(persisted).toMatchObject({ accessToken: rotated.access_token });
  });

  it('rechecks local cleanup success after navigation returns', async () => {
    let finish!: (value: boolean) => void;
    navigateRoot.mockReturnValue(new Promise<boolean>(resolve => { finish = resolve; }));
    const pending = auth.clearLocalSession();
    await vi.waitFor(() => expect(navigateRoot).toHaveBeenCalledOnce());
    await data.setAuthData(original);
    finish(true);
    await expect(pending).resolves.toBe(false);
    expect(data.auth).toMatchObject(original);
  });
});
