import '@angular/compiler';
import { HttpClient, HttpHeaders, HttpResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { TaskRequest } from '../../../core/device-v2/tasks/contract';
import { DataService } from '../../../core/services/data.service';
import { DeviceV2ManifestCache } from '../../../core/services/device-v2-manifest-cache.service';
import { TASK_CLIENT } from './timer.service';

describe('normal Timer catalog candidate provider', () => {
  const id = 'device_one';
  const fingerprint = '_W7kP1Zg_MdWvi_vMak98QiGKYmpX-nxOPq-Hk8S4C8';
  afterEach(() => { TestBed.resetTestingModule(); localStorage.clear(); });

  it.each([true, false])('uses the normal manifest cache and fresh authenticated HTTP header (match=%s)', async match => {
    const manifest = { revision: 1, fingerprint: 'f'.repeat(64), fields: [
      { id: 1, key: match ? 'power' : 'other', kind: 0, type: 0, access: 3 },
      { id: 2, key: 'level', kind: 0, type: 2, access: 3 },
    ] };
    const post = vi.fn((_url: string, request: TaskRequest) => {
      if (request.operation !== 'catalog') throw Error('UNEXPECTED_TASK_WRITE_OR_READ');
      const common = { tableRevision: 7, count: 0, capacity: 4, total: 1, fingerprint };
      return of(new HttpResponse({ status: 200, headers: new HttpHeaders({
        'Cache-Control': 'private, no-store', 'X-Blinker-Task-Read-Pacing': 'broker-v1',
      }), body: { status: 200, data: {
        contract: 'device-tasks/1', logicalDeviceId: id, requestId: request.requestId,
        state: 'verified', evidence: 'fresh', result: request.index === null
          ? { kind: 'catalog', ...common }
          : { kind: 'target', ...common, index: 0, key: 'power', valueType: 'boolean' },
      } } }));
    });
    TestBed.configureTestingModule({ providers: [
      { provide: DataService, useValue: { auth: { uuid: 'account_one' }, sessionEpoch: 1 } },
      { provide: HttpClient, useValue: { post } },
    ] });
    const manifests = TestBed.inject(DeviceV2ManifestCache);
    manifests.save(id, manifest);
    const load = vi.spyOn(manifests, 'load');
    const client = TestBed.inject(TASK_CLIENT);
    const result = await client.snapshot(id);
    expect(load).toHaveBeenCalledExactlyOnceWith(id);
    expect(result).toEqual({
      catalog: { capacity: 4, fingerprint, targets: [{ key: 'power', valueType: 'boolean' }] },
      table: { revision: 7, records: [] },
    });
    expect(post.mock.calls.map(([, request]) => request)).toMatchObject(match
      ? [{ operation: 'catalog', index: null }]
      : [{ operation: 'catalog', index: null }, { operation: 'catalog', index: 0, fingerprint }]);
    expect(post).toHaveBeenCalledTimes(match ? 1 : 2);
  });
});
