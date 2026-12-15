import '@angular/compiler';
import { Capacitor } from '@capacitor/core';
import { BehaviorSubject } from 'rxjs';
import { API } from '../../../configs/api.config';
import { base64UrlEncode } from '../../../core/device-v2/base64url';
import { DeviceTaskClient, TaskApi } from '../../../core/device-v2/tasks/client';
import { TaskRecord, TaskResponse } from '../../../core/device-v2/tasks/contract';
import { DataService } from '../../../core/services/data.service';
import { TimerService } from './timer.service';
import { TimingEditPage } from './timing-edit/timing-edit';

const id = 'device_session_fixture';
const auth = { uuid: 'fixture-owner', accessToken: 'fixture-access', refreshToken: 'fixture-refresh', tokenType: 'bearer' };
const record: TaskRecord = { taskId: 7, definitionRevision: 2, startSequence: 0, progress: 0, consumedUtcMillis: 0,
  definition: { enabled: true, key: 'power', valueType: 'boolean', value: true,
    schedule: { kind: 'countdown', durationMillis: 3000 } } };

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function setup() {
  const data = new DataService();
  await data.setAuthData(auth);
  const inventory = () => { data.device.dict[id] = { config: { mode: 'bbp2' } } as any; };
  inventory();
  let serial = 1, revision = 2;
  const records = [structuredClone(record)], journal = new Map<string, string>();
  // Only the transport and durable-store ports are controlled. Page, session,
  // lifecycle, intent validation and dispatch decisions use production classes.
  const execute = vi.fn<TaskApi['execute']>(async (_, request) => {
    const response: TaskResponse = { contract: 'device-tasks/1', logicalDeviceId: id,
      requestId: request.requestId, state: 'verified', evidence: 'fresh', result: null };
    if (request.operation === 'catalog') {
      const meta = { capacity: 4, total: 1, fingerprint: base64UrlEncode(new Uint8Array(32).fill(8)),
        tableRevision: revision, count: records.length };
      response.result = request.index === null ? { kind: 'catalog', ...meta }
        : { kind: 'target', ...meta, index: request.index, key: 'power', valueType: 'boolean' };
    } else if (request.operation === 'read') {
      response.result = request.index === null ? { kind: 'metadata', tableRevision: revision, count: records.length }
        : { kind: 'record', tableRevision: revision, count: records.length, index: request.index, record: records[request.index] };
    } else if (request.operation === 'remove') {
      expect(request.expectedRevision).toBe(revision);
      expect(request.taskId).toBe(7);
      records.splice(0); revision++;
      response.result = { kind: 'mutation', tableRevision: revision, count: 0, taskId: request.taskId, replayed: false };
    } else throw new Error('UNEXPECTED_FIXTURE_OPERATION');
    return response;
  });
  const client = new DeviceTaskClient({ execute }, {
    getItem: key => journal.get(key) ?? null,
    setItem: (key, value) => { journal.set(key, value); },
    removeItem: key => { journal.delete(key); },
  }, () => ({ authority: API.BASE_URL, accountId: data.auth?.uuid ?? '', sessionEpoch: data.sessionEpoch }),
  () => new Uint8Array(16).fill(serial++));
  const visibility = { active: new BehaviorSubject(true) };
  const timer = new TimerService(client, data, { load: () => undefined } as any, visibility as any);
  const dismissal = deferred<{ role: string }>();
  const onDidDismiss = vi.fn(() => dismissal.promise);
  const alert = { present: vi.fn(async () => undefined), onDidDismiss,
    dismiss: vi.fn(async () => true), remove: vi.fn() };
  const alerts = { create: vi.fn(async () => alert) };
  const nav = { navigateBack: vi.fn(async () => true) };
  const notices = { showToast: vi.fn(async () => undefined) };
  const route = { snapshot: { paramMap: { get: (name: string) => name === 'id' ? id : 'task-7' } } };
  const editor = new TimingEditPage(timer, route as any, nav as any, alerts as any, notices as any);
  await editor.ionViewWillEnter();
  expect(timer.ready).toBe(true); expect(editor.formLoaded).toBe(true);
  const removes = () => execute.mock.calls.filter(([, request]) => request.operation === 'remove');
  return { data, timer, editor, visibility, inventory, onDidDismiss, dismiss: dismissal.resolve,
    dismissal, alert, alerts, notices, removes, records, nav };
}

describe('normal timer editor session retirement', () => {
  beforeEach(() => {
    localStorage.clear(); sessionStorage.clear();
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
  });
  afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); });

  it('keeps a same-epoch token refresh compatible with an explicit delete confirmation', async () => {
    const f = await setup();
    try {
      const epoch = f.data.sessionEpoch, generation = f.timer.generation;
      const deletion = f.editor.deleteTask();
      await vi.waitFor(() => expect(f.onDidDismiss).toHaveBeenCalledOnce());
      expect(await f.data.replaceAuthData(auth, { ...auth, accessToken: 'fixture-refreshed' })).toBe(true);
      expect(f.data.sessionEpoch).toBe(epoch); expect(f.timer.generation).toBe(generation);
      f.dismiss({ role: 'confirm' }); await deletion;
      expect(f.removes()).toHaveLength(1); expect(f.nav.navigateBack).toHaveBeenCalledOnce();
      expect(f.notices.showToast).toHaveBeenCalledOnce();
    } finally { f.timer.ngOnDestroy(); }
  });

  it('does not accept an old delete dialog after logout and same-token login plus a fresh read', async () => {
    const f = await setup();
    try {
      const epoch = f.data.sessionEpoch, generation = f.timer.generation;
      const deletion = f.editor.deleteTask();
      await vi.waitFor(() => expect(f.onDidDismiss).toHaveBeenCalledOnce());
      await f.data.removeAuthData();
      expect(f.timer.ready).toBe(false);
      await f.data.setAuthData(auth); f.inventory();
      await f.timer.refresh();
      expect(f.data.sessionEpoch).toBeGreaterThan(epoch);
      expect(f.timer.generation).toBeGreaterThan(generation);
      expect(f.timer.ready).toBe(true); expect(f.timer.revision).toBe(2);
      expect(f.removes()).toHaveLength(0);
      f.dismiss({ role: 'confirm' }); await deletion;
      expect(f.removes()).toHaveLength(0);
      expect(f.records).toHaveLength(1); expect(f.nav.navigateBack).not.toHaveBeenCalled();
      expect(f.notices.showToast).not.toHaveBeenCalled();
    } finally { f.timer.ngOnDestroy(); }
  });

  it('does not accept an old delete dialog after background retirement and foreground reread', async () => {
    const f = await setup();
    try {
      const epoch = f.data.sessionEpoch, generation = f.timer.generation;
      const deletion = f.editor.deleteTask();
      await vi.waitFor(() => expect(f.onDidDismiss).toHaveBeenCalledOnce());
      f.visibility.active.next(false);
      expect(f.timer.ready).toBe(false);
      f.visibility.active.next(true);
      await vi.waitFor(() => expect(f.timer.ready).toBe(true));
      expect(f.data.sessionEpoch).toBe(epoch);
      expect(f.timer.generation).toBeGreaterThan(generation);
      expect(f.removes()).toHaveLength(0);
      f.dismiss({ role: 'confirm' }); await deletion;
      expect(f.removes()).toHaveLength(0);
      expect(f.records).toHaveLength(1); expect(f.nav.navigateBack).not.toHaveBeenCalled();
      expect(f.notices.showToast).not.toHaveBeenCalled();
    } finally { f.timer.ngOnDestroy(); }
  });

  it('still rejects an old delete dialog after the editor itself leaves', async () => {
    const f = await setup();
    try {
      const deletion = f.editor.deleteTask();
      await vi.waitFor(() => expect(f.onDidDismiss).toHaveBeenCalledOnce());
      f.editor.ionViewWillLeave();
      f.dismiss({ role: 'confirm' }); await deletion;
      expect(f.removes()).toHaveLength(0); expect(f.nav.navigateBack).not.toHaveBeenCalled();
      expect(f.notices.showToast).not.toHaveBeenCalled();
    } finally { f.timer.ngOnDestroy(); }
  });

  it('removes an unpresented alert returned after the actual account changes', async () => {
    const f = await setup(), created = deferred<typeof f.alert>();
    try {
      f.alerts.create.mockImplementationOnce(() => created.promise);
      const deletion = f.editor.deleteTask();
      expect(f.alerts.create).toHaveBeenCalledOnce();
      await f.data.setAuthData({ ...auth, uuid: 'fixture-other-owner' });
      f.inventory(); await f.timer.refresh();
      created.resolve(f.alert); await deletion;
      expect(f.alert.remove).toHaveBeenCalledOnce();
      expect(f.alert.present).not.toHaveBeenCalled(); expect(f.onDidDismiss).not.toHaveBeenCalled();
      expect(f.removes()).toHaveLength(0); expect(f.nav.navigateBack).not.toHaveBeenCalled();
      expect(f.notices.showToast).not.toHaveBeenCalled();
    } finally { f.timer.ngOnDestroy(); }
  });

  it('dismisses only its own alert when presentation finishes after retirement', async () => {
    const f = await setup(), presented = deferred<void>();
    try {
      f.alert.present.mockImplementationOnce(() => presented.promise);
      const deletion = f.editor.deleteTask();
      await vi.waitFor(() => expect(f.alert.present).toHaveBeenCalledOnce());
      f.visibility.active.next(false);
      presented.resolve(); await deletion;
      expect(f.alert.dismiss).toHaveBeenCalledOnce(); expect(f.onDidDismiss).not.toHaveBeenCalled();
      expect(f.removes()).toHaveLength(0); expect(f.nav.navigateBack).not.toHaveBeenCalled();
      expect(f.notices.showToast).not.toHaveBeenCalled();
    } finally { f.timer.ngOnDestroy(); }
  });

  it('does not publish a late dismissal error into a reopened session', async () => {
    const f = await setup();
    try {
      const deletion = f.editor.deleteTask();
      await vi.waitFor(() => expect(f.onDidDismiss).toHaveBeenCalledOnce());
      await f.data.removeAuthData(); await f.data.setAuthData(auth);
      f.inventory(); await f.timer.refresh();
      f.editor.error = 'new-view-feedback';
      f.dismissal.reject(new Error('retired-dialog-error')); await deletion;
      expect(f.editor.error).toBe('new-view-feedback');
      expect(f.removes()).toHaveLength(0); expect(f.nav.navigateBack).not.toHaveBeenCalled();
      expect(f.notices.showToast).not.toHaveBeenCalled();
    } finally { f.timer.ngOnDestroy(); }
  });

  it.each(['success', 'error'] as const)('suppresses retired %s delivery after a real confirmed write', async outcome => {
    const f = await setup(), completed = deferred<boolean>(), delivered = deferred<boolean>();
    const write = f.timer.write.bind(f.timer);
    try {
      // The real write finishes first; only delivery to the editor is held.
      vi.spyOn(f.timer, 'write').mockImplementation(async (...args) => {
        const confirmed = await write(...args); completed.resolve(confirmed); return delivered.promise;
      });
      const deletion = f.editor.deleteTask();
      await vi.waitFor(() => expect(f.onDidDismiss).toHaveBeenCalledOnce());
      f.dismiss({ role: 'confirm' });
      expect(await completed.promise).toBe(true); expect(f.removes()).toHaveLength(1);
      await f.data.removeAuthData(); await f.data.setAuthData(auth);
      f.inventory(); await f.timer.refresh();
      f.editor.error = 'new-view-feedback';
      if (outcome === 'success') delivered.resolve(true);
      else delivered.reject(new Error('retired-write-delivery'));
      await deletion;
      expect(f.removes()).toHaveLength(1); expect(f.nav.navigateBack).not.toHaveBeenCalled();
      expect(f.notices.showToast).not.toHaveBeenCalled(); expect(f.editor.error).toBe('new-view-feedback');
    } finally { f.timer.ngOnDestroy(); }
  });

  it('rechecks retirement between synchronous confirmation feedback and navigation', async () => {
    const f = await setup();
    try {
      f.notices.showToast.mockImplementationOnce(async () => { f.editor.ionViewWillLeave(); });
      const deletion = f.editor.deleteTask();
      await vi.waitFor(() => expect(f.onDidDismiss).toHaveBeenCalledOnce());
      f.dismiss({ role: 'confirm' }); await deletion;
      expect(f.removes()).toHaveLength(1); expect(f.notices.showToast).toHaveBeenCalledOnce();
      expect(f.nav.navigateBack).not.toHaveBeenCalled();
    } finally { f.timer.ngOnDestroy(); }
  });
});
