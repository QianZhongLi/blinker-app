import { NoticeService } from './notice.service';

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

describe('NoticeService loading ownership', () => {
  let service: NoticeService;
  let loading: ReturnType<typeof overlay>;
  let toast: ReturnType<typeof overlay>;
  let loadingCtrl: { create: ReturnType<typeof vi.fn> };
  let toastCtrl: { create: ReturnType<typeof vi.fn> };
  let tip: { show: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.useFakeTimers();
    loading = overlay();
    toast = overlay();
    loadingCtrl = { create: vi.fn().mockResolvedValue(loading) };
    toastCtrl = { create: vi.fn().mockResolvedValue(toast) };
    tip = { show: vi.fn() };
    service = new NoticeService(toastCtrl as never, loadingCtrl as never, {} as never, tip as never);
  });

  afterEach(async () => {
    await service.hideLoading();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('presents the login timeout toast and closes its own loading', async () => {
    await expect(service.showLoading('login')).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(toast.present).toHaveBeenCalledOnce();
    expect(loading.dismiss).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears an old timer so it cannot dismiss a new loading', async () => {
    await service.showLoading('login');
    await service.hideLoading();
    const newer = overlay();
    loadingCtrl.create.mockResolvedValue(newer);
    await service.showLoading('sendingCode');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(toastCtrl.create).not.toHaveBeenCalled();
    expect(newer.dismiss).not.toHaveBeenCalled();
  });

  it('does not present a late timeout toast or dismiss a newer loading', async () => {
    const creation = deferred<ReturnType<typeof overlay>>();
    toastCtrl.create.mockReturnValue(creation.promise);
    await service.showLoading('login');
    await vi.advanceTimersByTimeAsync(10_000);
    const newer = overlay();
    loadingCtrl.create.mockResolvedValue(newer);
    await service.showLoading('sendingCode');
    creation.resolve(toast);
    await vi.advanceTimersByTimeAsync(0);
    expect(toast.present).not.toHaveBeenCalled();
    expect(toast.remove).toHaveBeenCalled();
    expect(newer.dismiss).not.toHaveBeenCalled();
  });

  it('retires an older async create without presenting it over the newer loading', async () => {
    const creation = deferred<ReturnType<typeof overlay>>();
    loadingCtrl.create.mockReturnValueOnce(creation.promise);
    const first = service.showLoading('login');
    await vi.advanceTimersByTimeAsync(0);
    const newer = overlay();
    loadingCtrl.create.mockResolvedValue(newer);
    await service.showLoading('sendingCode');
    creation.resolve(loading);
    await first;
    expect(loading.present).not.toHaveBeenCalled();
    expect(loading.remove).toHaveBeenCalled();
    expect(service.loading).toBe(newer);
    expect(newer.dismiss).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hideLoading also cancels a still-pending create', async () => {
    const creation = deferred<ReturnType<typeof overlay>>();
    loadingCtrl.create.mockReturnValue(creation.promise);
    const pending = service.showLoading('login');
    await vi.advanceTimersByTimeAsync(0);
    await service.hideLoading();
    creation.resolve(loading);
    await pending;
    expect(loading.present).not.toHaveBeenCalled();
    expect(loading.remove).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not arm a timeout after an old present settles late', async () => {
    const presentation = deferred<void>();
    loading.present.mockReturnValue(presentation.promise);
    const first = service.showLoading('login');
    await vi.advanceTimersByTimeAsync(0);
    const newer = overlay();
    loadingCtrl.create.mockResolvedValue(newer);
    await service.showLoading('sendingCode');
    presentation.resolve();
    await first;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(service.loading).toBe(newer);
    expect(newer.dismiss).not.toHaveBeenCalled();
    expect(toastCtrl.create).not.toHaveBeenCalled();
  });

  it('a stale present rejection cannot clear the newer loading', async () => {
    const presentation = deferred<void>();
    loading.present.mockReturnValue(presentation.promise);
    const first = service.showLoading('login');
    const failure = expect(first).rejects.toThrow('synthetic');
    await vi.advanceTimersByTimeAsync(0);
    const newer = overlay();
    loadingCtrl.create.mockResolvedValue(newer);
    await service.showLoading('sendingCode');
    presentation.reject(new Error('synthetic'));
    await failure;
    expect(service.loading).toBe(newer);
    expect(newer.dismiss).not.toHaveBeenCalled();
  });

  it('keeps legacy no-argument hideLoading and void results compatible', async () => {
    await expect(service.showLoading('upload')).resolves.toBeUndefined();
    await expect(service.hideLoading()).resolves.toBeUndefined();
    expect(loading.dismiss).toHaveBeenCalledOnce();
  });

  it('an already aborted caller cannot replace another caller loading', async () => {
    await service.showLoading('upload');
    const operation = new AbortController();
    operation.abort();
    await service.showLoading('login', operation.signal);
    expect(loadingCtrl.create).toHaveBeenCalledOnce();
    expect(loading.dismiss).not.toHaveBeenCalled();
    expect(service.loading).toBe(loading);
  });

  it('abort retires its pending create without presenting or setting a timer', async () => {
    const operation = new AbortController();
    const creation = deferred<ReturnType<typeof overlay>>();
    loadingCtrl.create.mockReturnValue(creation.promise);
    const pending = service.showLoading('login', operation.signal);
    await vi.advanceTimersByTimeAsync(0);
    operation.abort();
    creation.resolve(loading);
    await pending;
    expect(loading.present).not.toHaveBeenCalled();
    expect(loading.remove).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('old abort and scoped hide cannot retire a newer caller loading', async () => {
    const operation = new AbortController();
    await service.showLoading('login', operation.signal);
    const newer = overlay();
    loadingCtrl.create.mockResolvedValue(newer);
    await service.showLoading('load');
    operation.abort();
    await service.hideLoading(operation.signal);
    expect(service.loading).toBe(newer);
    expect(newer.dismiss).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
  });

  it('removes a failed create ownership without poisoning a later legacy call', async () => {
    const operation = new AbortController();
    loadingCtrl.create.mockRejectedValueOnce(new Error('synthetic'));
    await expect(service.showLoading('login', operation.signal)).rejects.toThrow('synthetic');
    await service.showLoading('upload');
    operation.abort();
    expect(service.loading).toBe(loading);
    expect(loading.dismiss).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retires a late timeout presentation without dismissing newer loading', async () => {
    const presentation = deferred<void>();
    toast.present.mockReturnValue(presentation.promise);
    await service.showLoading('login');
    await vi.advanceTimersByTimeAsync(10_000);
    const newer = overlay();
    loadingCtrl.create.mockResolvedValue(newer);
    await service.showLoading('sendingCode');
    presentation.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(toast.dismiss).toHaveBeenCalledOnce();
    expect(newer.dismiss).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['connect', 'load'])(
    'preserves the existing %s timeout behavior for legacy callers', async (content) => {
      await service.showLoading(content);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(toastCtrl.create).toHaveBeenCalledWith(service.loadTimeoutMess[content]);
      expect(toast.present).toHaveBeenCalledOnce();
      expect(loading.dismiss).toHaveBeenCalledOnce();
    },
  );

  it('provides sending-code loading text and a user-facing login failure', async () => {
    await service.showLoading('sendingCode');
    expect(loadingCtrl.create).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.any(String), spinner: 'crescent',
    }));
    await service.showToast('loginFailed');
    expect(tip.show).toHaveBeenCalledWith(expect.objectContaining({ type: 'warn' }));
    expect(tip.show.mock.calls[0][0].message).not.toBe('loginFailed');
  });
});
