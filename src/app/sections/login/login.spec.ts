import { LoginPage } from './login';
import { NoticeService } from '../../core/services/notice.service';
import { DataService } from '../../core/services/data.service';
import { UserService } from '../../core/services/user.service';
import { of } from 'rxjs';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

function overlay() {
  return {
    present: vi.fn().mockResolvedValue(undefined),
    dismiss: vi.fn().mockResolvedValue(true),
    remove: vi.fn(),
  };
}

describe('LoginPage normal form lifecycle', () => {
  let page: LoginPage;
  let notice: NoticeService;
  let auth: {
    sendEmailCode: ReturnType<typeof vi.fn>;
    loginWithEmailCode: ReturnType<typeof vi.fn>;
    loginWithGithub: ReturnType<typeof vi.fn>;
    loginWithWechat: ReturnType<typeof vi.fn>;
  };
  let user: { getAllInfo: ReturnType<typeof vi.fn> };
  let nav: { navigateRoot: ReturnType<typeof vi.fn> };
  let loading: ReturnType<typeof overlay>;
  let loadingCtrl: { create: ReturnType<typeof vi.fn> };
  let modalCtrl: { create: ReturnType<typeof vi.fn> };
  let toasts: ReturnType<typeof vi.spyOn>;
  let data: DataService;
  const sendEvent = () => ({ preventDefault: vi.fn() }) as unknown as Event;

  beforeEach(async () => {
    vi.useFakeTimers();
    localStorage.clear();
    sessionStorage.clear();
    data = new DataService();
    await data.setAuthData({ accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh', tokenType: 'bearer' });
    loading = overlay();
    loadingCtrl = { create: vi.fn().mockResolvedValue(loading) };
    modalCtrl = { create: vi.fn().mockResolvedValue(overlay()) };
    notice = new NoticeService(
      { create: vi.fn().mockResolvedValue(overlay()) } as never,
      loadingCtrl as never,
      {} as never,
      { show: vi.fn() } as never,
    );
    toasts = vi.spyOn(notice, 'showToast');
    auth = {
      sendEmailCode: vi.fn().mockResolvedValue(true),
      loginWithEmailCode: vi.fn().mockResolvedValue(true),
      loginWithGithub: vi.fn().mockResolvedValue(true),
      loginWithWechat: vi.fn().mockResolvedValue(true),
    };
    user = { getAllInfo: vi.fn().mockResolvedValue(true) };
    nav = { navigateRoot: vi.fn().mockResolvedValue(true) };
    page = new LoginPage(
      auth as never, user as never, notice, nav as never, modalCtrl as never,
      data, { hasPending: false } as never,
      { snapshot: { queryParamMap: { get: () => null } } } as never,
    );
    page.email = 'synthetic@example.invalid';
    page.code = '123456';
  });

  afterEach(() => {
    page.ngOnDestroy();
    vi.clearAllTimers();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('preserves email and code validation without starting authentication', async () => {
    page.email = 'invalid';
    await page.sendCode(sendEvent());
    await page.login();
    expect(toasts).toHaveBeenCalledWith('needValidEmail');
    page.email = 'synthetic@example.invalid';
    page.code = '123';
    await page.login();
    expect(toasts).toHaveBeenCalledWith('needVerifyCode');
    expect(auth.sendEmailCode).not.toHaveBeenCalled();
    expect(auth.loginWithEmailCode).not.toHaveBeenCalled();
    expect(loadingCtrl.create).not.toHaveBeenCalled();
  });

  it('preserves ordinary email login and the home return route', async () => {
    await page.login();
    expect(auth.loginWithEmailCode).toHaveBeenCalledWith('synthetic@example.invalid', '123456');
    expect(user.getAllInfo).toHaveBeenCalledOnce();
    expect(loading.dismiss).toHaveBeenCalled();
    expect(nav.navigateRoot).toHaveBeenCalledWith('/');
    expect(toasts).not.toHaveBeenCalled();
  });

  it('does not navigate when the real inventory service returns false for an incomplete user', async () => {
    const inventoryHttp = { get: vi.fn(() => of({ data: {} })) };
    const actualUser = new UserService(inventoryHttp as never, data, notice);
    user.getAllInfo.mockImplementation(() => actualUser.getAllInfo());
    await page.login();
    expect(inventoryHttp.get).toHaveBeenCalledTimes(4);
    expect(data.userLoadError.value).toBeInstanceOf(Error);
    expect(nav.navigateRoot).not.toHaveBeenCalled();
    expect(toasts).toHaveBeenCalledWith('loginFailed');
    expect(page.busy).toBe(false);
  });

  it.each(['logout', 'switch', 'same-token switch'] as const)(
    'ignores inventory false after %s without toasting over the new session', async change => {
      const inventory = deferred<boolean>();
      user.getAllInfo.mockReturnValue(inventory.promise);
      const pending = page.login();
      await vi.advanceTimersByTimeAsync(0);
      expect(user.getAllInfo).toHaveBeenCalledOnce();
      const previous = { ...data.auth! };
      if (change === 'logout') await data.removeAuthData();
      else await data.setAuthData(change === 'same-token switch' ? previous : {
        accessToken: 'synthetic-new-access', refreshToken: 'synthetic-new-refresh', tokenType: 'bearer',
      });
      inventory.resolve(false);
      await pending;
      expect(nav.navigateRoot).not.toHaveBeenCalled();
      expect(toasts).not.toHaveBeenCalled();
      expect(page.busy).toBe(false);
    },
  );

  for (const boundary of ['inventory', 'loading dismissal'] as const) {
    for (const outcome of ['success', 'rejection'] as const) {
      it.each(['logout', 'switch', 'same-token switch'] as const)(
        `retires ${boundary} ${outcome} after %s`, async change => {
          const result = deferred<boolean>();
          if (boundary === 'inventory') user.getAllInfo.mockReturnValue(result.promise);
          else loading.dismiss.mockReturnValue(result.promise);
          const pending = page.login();
          await vi.advanceTimersByTimeAsync(0);
          expect(user.getAllInfo).toHaveBeenCalledOnce();
          if (boundary === 'loading dismissal') expect(loading.dismiss).toHaveBeenCalledOnce();
          const previous = { ...data.auth! };
          const epoch = data.sessionEpoch;
          if (change === 'logout') await data.removeAuthData();
          else await data.setAuthData(change === 'same-token switch' ? previous : {
            accessToken: 'synthetic-new-access', refreshToken: 'synthetic-new-refresh', tokenType: 'bearer',
          });
          expect(data.sessionEpoch).toBe(epoch + 1);
          const current = data.auth;
          if (outcome === 'success') result.resolve(true);
          else result.reject(new Error('synthetic stale failure'));
          await pending;
          expect(nav.navigateRoot).not.toHaveBeenCalled();
          expect(toasts).not.toHaveBeenCalled();
          expect(data.auth).toBe(current);
          expect(page.busy).toBe(false);
        },
      );
    }
  }

  it('allows a same-session token refresh during inventory', async () => {
    const inventory = deferred<boolean>();
    user.getAllInfo.mockReturnValue(inventory.promise);
    const pending = page.login();
    await vi.advanceTimersByTimeAsync(0);
    const epoch = data.sessionEpoch;
    await data.replaceAuthData(data.auth!, {
      accessToken: 'synthetic-rotated-access', refreshToken: 'synthetic-rotated-refresh', tokenType: 'bearer',
    });
    expect(data.sessionEpoch).toBe(epoch);
    inventory.resolve(true);
    await pending;
    expect(nav.navigateRoot).toHaveBeenCalledWith('/');
    expect(toasts).not.toHaveBeenCalled();
  });

  it('does not let a stale inventory error dismiss the new session loading', async () => {
    const inventory = deferred<boolean>();
    user.getAllInfo.mockReturnValue(inventory.promise);
    const pending = page.login();
    await vi.advanceTimersByTimeAsync(0);
    await data.setAuthData({ ...data.auth! });
    const newer = overlay();
    loadingCtrl.create.mockResolvedValue(newer);
    await notice.showLoading('load');
    inventory.reject(new Error('synthetic stale failure'));
    await pending;
    expect(newer.dismiss).not.toHaveBeenCalled();
    expect(toasts).not.toHaveBeenCalled();
    expect(nav.navigateRoot).not.toHaveBeenCalled();
  });

  it('shows the existing failure message when email login returns false', async () => {
    auth.loginWithEmailCode.mockResolvedValue(false);
    await page.login();
    expect(toasts).toHaveBeenCalledWith('loginFailed');
    expect(user.getAllInfo).not.toHaveBeenCalled();
    expect(nav.navigateRoot).not.toHaveBeenCalled();
    expect(loading.dismiss).toHaveBeenCalled();
  });

  it.each(['loginWithGithub', 'loginWithWechat'] as const)(
    'preserves the silent false result from %s', async (method) => {
      auth.loginWithGithub.mockResolvedValue(false);
      auth.loginWithWechat.mockResolvedValue(false);
      await page[method]();
      expect(toasts).not.toHaveBeenCalled();
      expect(user.getAllInfo).not.toHaveBeenCalled();
      expect(nav.navigateRoot).not.toHaveBeenCalled();
      expect(loading.dismiss).toHaveBeenCalled();
    },
  );

  it('blocks concurrent email/social login and code dispatch before loading resolves', async () => {
    const creation = deferred<ReturnType<typeof overlay>>();
    loadingCtrl.create.mockReturnValue(creation.promise);
    const first = page.login();
    const duplicate = page.login();
    const github = page.loginWithGithub();
    const wechat = page.loginWithWechat();
    const send = page.sendCode(sendEvent());
    await vi.advanceTimersByTimeAsync(0);
    creation.resolve(loading);
    await Promise.all([first, duplicate, github, wechat, send]);
    expect(auth.loginWithEmailCode).toHaveBeenCalledOnce();
    expect(auth.loginWithGithub).not.toHaveBeenCalled();
    expect(auth.loginWithWechat).not.toHaveBeenCalled();
    expect(auth.sendEmailCode).not.toHaveBeenCalled();
  });

  it('snapshots form values before waiting for the loading overlay', async () => {
    const creation = deferred<ReturnType<typeof overlay>>();
    loadingCtrl.create.mockReturnValue(creation.promise);
    const pending = page.login();
    await vi.advanceTimersByTimeAsync(0);
    page.email = 'other@example.invalid';
    page.code = '654321';
    creation.resolve(loading);
    await pending;
    expect(auth.loginWithEmailCode).toHaveBeenCalledWith('synthetic@example.invalid', '123456');
  });

  it('blocks duplicate sends and resends during the existing countdown', async () => {
    const result = deferred<boolean>();
    auth.sendEmailCode.mockReturnValue(result.promise);
    const first = page.sendCode(sendEvent());
    const duplicate = page.sendCode(sendEvent());
    await vi.advanceTimersByTimeAsync(0);
    result.resolve(true);
    await Promise.all([first, duplicate]);
    await page.sendCode(sendEvent());
    expect(auth.sendEmailCode).toHaveBeenCalledOnce();
    expect(page.countdown).toBe(60);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.countdown).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cleans up send rejection, reports failure, and permits an explicit retry', async () => {
    auth.sendEmailCode.mockRejectedValueOnce(new Error('synthetic private detail'));
    await expect(page.sendCode(sendEvent())).resolves.toBeUndefined();
    expect(loading.dismiss).toHaveBeenCalled();
    expect(toasts).toHaveBeenCalledWith('sendCodeFailed');
    expect(page.countdown).toBe(0);
    await page.sendCode(sendEvent());
    expect(auth.sendEmailCode).toHaveBeenCalledTimes(2);
    expect(toasts).toHaveBeenLastCalledWith('codeSent');
  });

  it.each(['authentication', 'inventory'] as const)(
    'cleans up %s rejection without navigating or exposing the error', async (boundary) => {
      const error = new Error('synthetic private detail');
      if (boundary === 'authentication') auth.loginWithEmailCode.mockRejectedValue(error);
      else user.getAllInfo.mockRejectedValue(error);
      await expect(page.login()).resolves.toBeUndefined();
      expect(toasts).toHaveBeenCalledWith('loginFailed');
      expect(JSON.stringify(toasts.mock.calls)).not.toContain(error.message);
      expect(nav.navigateRoot).not.toHaveBeenCalled();
      expect(loading.dismiss).toHaveBeenCalled();
    },
  );

  it('does not present a late loading overlay or dispatch auth after destroy', async () => {
    const creation = deferred<ReturnType<typeof overlay>>();
    loadingCtrl.create.mockReturnValue(creation.promise);
    const pending = page.login();
    await vi.advanceTimersByTimeAsync(0);
    page.ngOnDestroy();
    creation.resolve(loading);
    await pending;
    expect(loading.present).not.toHaveBeenCalled();
    expect(loading.remove).toHaveBeenCalled();
    expect(auth.loginWithEmailCode).not.toHaveBeenCalled();
    expect(toasts).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not start a countdown or toast when send completes after destroy', async () => {
    const result = deferred<boolean>();
    auth.sendEmailCode.mockReturnValue(result.promise);
    const pending = page.sendCode(sendEvent());
    await vi.advanceTimersByTimeAsync(0);
    page.ngOnDestroy();
    result.resolve(true);
    await pending;
    expect(page.countdown).toBe(0);
    expect(toasts).not.toHaveBeenCalled();
    expect(loading.dismiss).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['authentication', 'inventory'] as const)(
    'ignores late %s success after destroy', async (boundary) => {
      const result = deferred<boolean>();
      if (boundary === 'authentication') auth.loginWithEmailCode.mockReturnValue(result.promise);
      else user.getAllInfo.mockReturnValue(result.promise);
      const pending = page.login();
      await vi.advanceTimersByTimeAsync(0);
      page.ngOnDestroy();
      result.resolve(true);
      await pending;
      if (boundary === 'authentication') expect(user.getAllInfo).not.toHaveBeenCalled();
      expect(nav.navigateRoot).not.toHaveBeenCalled();
      expect(toasts).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('ignores late failure and does not dismiss a newer unrelated loading', async () => {
    const result = deferred<boolean>();
    auth.loginWithEmailCode.mockReturnValue(result.promise);
    const pending = page.login();
    await vi.advanceTimersByTimeAsync(0);
    page.ngOnDestroy();
    const newer = overlay();
    loadingCtrl.create.mockResolvedValue(newer);
    await notice.showLoading('load');
    result.reject(new Error('synthetic late failure'));
    await expect(pending).resolves.toBeUndefined();
    expect(newer.dismiss).not.toHaveBeenCalled();
    expect(toasts).not.toHaveBeenCalled();
  });

  it('restarts the countdown without leaking an interval', async () => {
    page.startCountdown();
    page.startCountdown();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.countdown).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not open a late agreement modal after destroy', async () => {
    const modal = overlay();
    const creation = deferred<typeof modal>();
    modalCtrl.create.mockReturnValue(creation.promise);
    const pending = page.openUrl(page.USER_AGREEMENT, 'Agreement');
    page.ngOnDestroy();
    creation.resolve(modal);
    await pending;
    expect(modal.present).not.toHaveBeenCalled();
    expect(modal.remove).toHaveBeenCalled();
  });

  it('preserves the normal agreement modal and its configured URL', async () => {
    await page.openUrl(page.USER_AGREEMENT, 'Agreement');
    expect(modalCtrl.create).toHaveBeenCalledWith(expect.objectContaining({
      backdropDismiss: false,
      componentProps: { docTitle: 'Agreement', docUrl: page.USER_AGREEMENT },
    }));
    const modal = await modalCtrl.create.mock.results[0].value;
    expect(modal.present).toHaveBeenCalledOnce();
  });

  it('ignores all auth entry points called after destroy', async () => {
    page.ngOnDestroy();
    page.email = '';
    await page.login();
    await page.loginWithGithub();
    await page.loginWithWechat();
    await page.sendCode(sendEvent());
    await page.openUrl(page.PRIVACY_POLICY, 'Privacy');
    expect(loadingCtrl.create).not.toHaveBeenCalled();
    expect(modalCtrl.create).not.toHaveBeenCalled();
    expect(toasts).not.toHaveBeenCalled();
    for (const method of Object.values(auth)) expect(method).not.toHaveBeenCalled();
  });

  it('retires a loading that finishes presenting after destroy without dispatching auth', async () => {
    const presentation = deferred<void>();
    loading.present.mockReturnValue(presentation.promise);
    const pending = page.login();
    await vi.advanceTimersByTimeAsync(0);
    page.ngOnDestroy();
    presentation.resolve();
    await pending;
    expect(loading.dismiss).toHaveBeenCalled();
    expect(auth.loginWithEmailCode).not.toHaveBeenCalled();
    expect(toasts).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not navigate if destroy happens while the completed login loading is dismissing', async () => {
    const dismissal = deferred<boolean>();
    loading.dismiss.mockReturnValue(dismissal.promise);
    const pending = page.login();
    await vi.advanceTimersByTimeAsync(0);
    expect(user.getAllInfo).toHaveBeenCalledOnce();
    page.ngOnDestroy();
    dismissal.resolve(true);
    await pending;
    expect(nav.navigateRoot).not.toHaveBeenCalled();
    expect(toasts).not.toHaveBeenCalled();
  });
});
