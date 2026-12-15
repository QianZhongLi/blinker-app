import { HttpBackend, HttpClient, HttpEvent, HttpRequest, HttpResponse } from '@angular/common/http';
import { Observable, Subject, Subscriber } from 'rxjs';
import { API } from '../../../configs/api.config';
import { GatewayHttpError } from '../../../core/model/response.model';
import type { BlinkerDevice } from '../../../core/model/device.model';
import { CUSTOM_PANEL_TEMPLATE } from '../../../device/custom-panel/custom-panel-template';
import { ATOM_GUIDE } from '../../../device/custom-panel/atom-catalog';
import { CustomPanelEditorComponent } from './custom-panel-editor.component';

type Delivery = { request: HttpRequest<unknown>; subscriber: Subscriber<HttpEvent<unknown>>; closed: boolean };

// The production component and HttpClient run unchanged; this backend never opens a socket.
class GenerationBackend implements HttpBackend {
  readonly deliveries: Delivery[] = [];

  handle(request: HttpRequest<unknown>): Observable<HttpEvent<unknown>> {
    return new Observable(subscriber => {
      const delivery = { request, subscriber, closed: false };
      this.deliveries.push(delivery);
      return () => { delivery.closed = true; };
    });
  }

  deliver(delivery: Delivery, outcome: 'success' | 'error'): void {
    if (outcome === 'error') {
      delivery.subscriber.error(new GatewayHttpError({ httpStatus: 403,
        code: 'INTERFACE_AI_ACCESS_DENIED', message: 'controlled refusal' }));
      return;
    }
    delivery.subscriber.next(new HttpResponse({ body: JSON.stringify({ type: 'complete', mode: 'custom',
      data: { html: '<main>Controlled generated panel</main>' } }) + '\n' }));
    delivery.subscriber.complete();
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('custom panel editor session delivery', () => {
  let editor: CustomPanelEditorComponent;
  let backend: GenerationBackend;
  let sessions: Subject<void>;
  let host: { sessionVersion: number; sessionChanges: Subject<void> };
  let devices: { saveDeviceConfig: ReturnType<typeof vi.fn> };
  let panels: { save: ReturnType<typeof vi.fn>; install: ReturnType<typeof vi.fn> };
  let consoles: { save: ReturnType<typeof vi.fn> };
  let nav: { navigateRoot: ReturnType<typeof vi.fn> };
  let alerts: { create: ReturnType<typeof vi.fn> };
  let alert: { present: ReturnType<typeof vi.fn>; onDidDismiss: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn> };
  let busy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    backend = new GenerationBackend();
    sessions = new Subject();
    host = { sessionVersion: 1, sessionChanges: sessions };
    devices = { saveDeviceConfig: vi.fn().mockResolvedValue(true) };
    panels = { save: vi.fn().mockResolvedValue({ revision: 2 }), install: vi.fn() };
    consoles = { save: vi.fn() };
    nav = { navigateRoot: vi.fn().mockResolvedValue(true) };
    alert = { present: vi.fn().mockResolvedValue(undefined),
      onDidDismiss: vi.fn().mockResolvedValue({ role: 'discard' }), dismiss: vi.fn().mockResolvedValue(true) };
    alerts = { create: vi.fn().mockResolvedValue(alert) };
    editor = new CustomPanelEditorComponent(new HttpClient(backend), devices as never, panels as never,
      nav as never, alerts as never, { markForCheck: vi.fn() } as never, consoles as never, host as never);
    editor.device = { id: 'owned-device', deviceName: 'owned-device',
      config: { mode: 'mqtt', broker: '', customName: 'Owned device', layouter: '{"dashboard":[]}' },
      data: {}, storage: {}, subject: new Subject() } as BlinkerDevice;
    editor.cards = [{ field: { key: 'power', role: 'property', valueType: 'boolean', value: true },
      widget: { title: 'Power' } }] as never;
    editor.ready = true;
    editor.ngOnChanges();
    editor.prompt = 'Make the switch larger';
    busy = vi.fn();
    editor.busy.subscribe(busy);
  });

  afterEach(() => { editor.ngOnDestroy(); sessions.complete(); });

  function begin(): Delivery {
    editor.generate();
    return backend.deliveries[backend.deliveries.length - 1];
  }

  function switchSession(notify = true): void {
    host.sessionVersion++;
    if (notify) sessions.next();
  }

  function generated(): void { backend.deliver(begin(), 'success'); }

  it('keeps the current workflow request and successful generation unchanged', () => {
    const delivery = begin();
    expect(delivery.request.url).toBe(API.INTERFACE_WORKFLOW);
    expect(delivery.request.method).toBe('POST');
    expect(delivery.request.responseType).toBe('text');
    expect(delivery.request.headers.get('Accept')).toBe('application/x-ndjson');
    expect(delivery.request.body).toEqual({ mode: 'custom', prompt: editor.prompt, theme: 'natural',
      fields: [{ key: 'power', role: 'property', valueType: 'boolean', label: 'Power' }],
      catalog: ATOM_GUIDE, template: CUSTOM_PANEL_TEMPLATE, html: CUSTOM_PANEL_TEMPLATE });
    backend.deliver(delivery, 'success');
    expect(editor.preview?.html).toBe('<main>Controlled generated panel</main>');
    expect(editor.canApply).toBe(true);
    expect(editor.prompt).toBe('');
    expect(editor.error).toBe('');
    expect(editor.generating).toBe(false);
    expect(busy.mock.calls.map(call => call[0])).toEqual([true, false]);
  });

  it('still presents a current-session permission refusal', () => {
    backend.deliver(begin(), 'error');
    expect(editor.error).toContain('权限');
    expect(editor.preview).toBeUndefined();
    expect(editor.generating).toBe(false);
  });

  it('does not cancel a token refresh that keeps the same session version', () => {
    const delivery = begin();
    sessions.next();
    expect(delivery.closed).toBe(false);
    backend.deliver(delivery, 'success');
    expect(editor.preview).toBeDefined();
  });

  it.each(['success', 'error'] as const)('retires an old-session late %s without changing the next generation', outcome => {
    const old = begin();
    switchSession();
    expect(old.closed).toBe(true);
    expect(editor.generating).toBe(false);
    const current = begin();
    backend.deliver(old, outcome);
    expect(editor.preview).toBeUndefined();
    expect(editor.error).toBe('');
    expect(editor.generating).toBe(true);
    expect(busy.mock.lastCall).toEqual([true]);
    backend.deliver(current, 'success');
    expect(editor.preview).toBeDefined();
  });

  it.each(['success', 'error'] as const)('also fences a late %s before the session notification arrives', outcome => {
    const old = begin();
    switchSession(false);
    backend.deliver(old, outcome);
    expect(editor.preview).toBeUndefined();
    expect(editor.error).toBe('');
    expect(editor.message).toBe('');
    sessions.next();
    expect(editor.generating).toBe(false);
  });

  it('cancels generation through the normal successful leave guard', async () => {
    const old = begin();
    expect(await editor.canDeactivate()).toBe(true);
    expect(old.closed).toBe(true);
    backend.deliver(old, 'success');
    expect(editor.preview).toBeUndefined();
    expect(editor.generating).toBe(false);
  });

  it('preserves generation when the user declines to leave', async () => {
    generated();
    const old = begin();
    alert.onDidDismiss.mockResolvedValueOnce({ role: 'cancel' });
    expect(await editor.canDeactivate()).toBe(false);
    expect(old.closed).toBe(false);
    backend.deliver(old, 'success');
    expect(editor.canApply).toBe(true);
  });

  it.each(['create', 'present', 'dismiss'] as const)('rejects a stale leave continuation after alert %s', async phase => {
    generated();
    const wait = deferred<any>();
    if (phase === 'create') alerts.create.mockReturnValueOnce(wait.promise);
    if (phase === 'present') alert.present.mockReturnValueOnce(wait.promise);
    if (phase === 'dismiss') alert.onDidDismiss.mockReturnValueOnce(wait.promise);
    const leaving = editor.canDeactivate();
    await vi.waitFor(() => expect(phase === 'create' ? alerts.create
      : phase === 'present' ? alert.present : alert.onDidDismiss).toHaveBeenCalledOnce());
    switchSession();
    const current = begin();
    wait.resolve(phase === 'create' ? alert : phase === 'dismiss' ? { role: 'discard' } : undefined);
    expect(await leaving).toBe(false);
    expect(current.closed).toBe(false);
    expect(editor.generating).toBe(true);
    if (phase === 'create') expect(alert.present).not.toHaveBeenCalled();
    if (phase === 'present') expect(alert.dismiss).toHaveBeenCalledOnce();
  });

  it('retires pending delivery when the component is destroyed', () => {
    const delivery = begin();
    editor.ngOnDestroy();
    expect(delivery.closed).toBe(true);
    backend.deliver(delivery, 'error');
    expect(editor.error).toBe('');
    expect(sessions.observed).toBe(false);
  });

  it('keeps the existing capability-change cancellation', () => {
    const delivery = begin();
    editor.cards = [];
    editor.ngOnChanges();
    expect(delivery.closed).toBe(true);
    expect(editor.error).toContain('设备能力已变化');
  });

  it('does not deliver a generated panel after the owner permission is revoked', () => {
    const delivery = begin();
    editor.device.config.isShared = true;
    editor.device.config.canEditConsole = false;
    backend.deliver(delivery, 'success');
    expect(editor.preview).toBeUndefined();
    expect(editor.canApply).toBe(false);
  });

  it('keeps owner, shared-read-only and preview generation admission unchanged', () => {
    editor.device.config.isShared = true;
    editor.generate();
    expect(backend.deliveries).toHaveLength(0);
    editor.device.config.isShared = false;
    editor.device.config.isPreview = true;
    editor.generate();
    expect(backend.deliveries).toHaveLength(0);
    expect(editor.error).toContain('自己的设备');
  });

  it('keeps the current legacy save protocol and installation order', async () => {
    generated();
    await editor.apply();
    expect(panels.save).toHaveBeenCalledWith(editor.device, expect.objectContaining({ columns: 8 }), {},
      0, 'custom', editor.preview);
    expect(panels.install).toHaveBeenCalledWith(editor.device, { revision: 2 });
    expect(nav.navigateRoot).toHaveBeenCalledWith('/device/owned-device');
    expect(editor.saving).toBe(false);
  });

  it.each(['legacy', 'local-v2', 'cloud-v2'] as const)('does not commit a late %s save to local state', async mode => {
    generated();
    const wait = deferred<any>();
    if (mode === 'legacy') panels.save.mockReturnValueOnce(wait.promise);
    else {
      editor.device.config.mode = 'bbp2';
      editor.device.cloudEnabled = mode === 'cloud-v2';
      (mode === 'cloud-v2' ? consoles.save : devices.saveDeviceConfig).mockReturnValueOnce(wait.promise);
    }
    const config = { ...editor.device.config };
    const saving = editor.apply();
    switchSession();
    begin();
    wait.resolve(mode === 'local-v2' ? true : { revision: 2 });
    await saving;
    expect(editor.device.config).toEqual(config);
    expect(editor.record).toBeUndefined();
    expect(panels.install).not.toHaveBeenCalled();
    expect(nav.navigateRoot).not.toHaveBeenCalled();
    expect(editor.error).toBe('');
    expect(editor.generating).toBe(true);
    expect(busy.mock.lastCall).toEqual([true]);
  });

  it('ignores a stale save rejection instead of overwriting the current operation', async () => {
    generated();
    const wait = deferred<any>();
    panels.save.mockReturnValueOnce(wait.promise);
    const saving = editor.apply();
    switchSession();
    begin();
    wait.reject(new Error('old save failure'));
    await saving;
    expect(editor.error).toBe('');
    expect(editor.generating).toBe(true);
    expect(busy.mock.lastCall).toEqual([true]);
  });

  it.each(['success', 'error'] as const)('releases saving after a replacement device and late %s', async outcome => {
    generated();
    const wait = deferred<any>();
    panels.save.mockReturnValueOnce(wait.promise);
    const saving = editor.apply();
    editor.device = { ...editor.device, config: { ...editor.device.config } } as BlinkerDevice;
    editor.ngOnChanges();
    if (outcome === 'success') wait.resolve({ revision: 2 });
    else wait.reject(new Error('retired device save'));
    await saving;
    expect(editor.saving).toBe(false);
    expect(editor.canApply).toBe(true);
    expect(busy.mock.lastCall).toEqual([false]);
    expect(editor.record).toBeUndefined();
    expect(editor.error).toBe('');
    expect(panels.install).not.toHaveBeenCalled();
    expect(nav.navigateRoot).not.toHaveBeenCalled();
  });

  it('does not release the replacement save when an old session finishes', async () => {
    generated();
    const oldWait = deferred<any>();
    const newWait = deferred<any>();
    panels.save.mockReturnValueOnce(oldWait.promise).mockReturnValueOnce(newWait.promise);
    const oldSaving = editor.apply();
    switchSession();
    generated();
    const newSaving = editor.apply();
    oldWait.resolve({ revision: 2 });
    await oldSaving;
    expect(editor.saving).toBe(true);
    expect(busy.mock.lastCall).toEqual([true]);
    expect(panels.install).not.toHaveBeenCalled();
    newWait.resolve({ revision: 3 });
    await newSaving;
    expect(editor.saving).toBe(false);
    expect(panels.install).toHaveBeenCalledExactlyOnceWith(editor.device, { revision: 3 });
  });
});
