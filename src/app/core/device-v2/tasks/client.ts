import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, fromEvent, takeUntil, timeout, timer } from 'rxjs';
import { API } from '../../../configs/api.config';
import { DeviceV2AccountContext, deviceV2AccountStoragePrefix, validateDeviceV2AccountScope } from '../account-scope';
import { base64UrlEncode } from '../base64url';
import { IntentStorage } from '../intent-storage';
import { TaskCatalog, TaskIntent, TaskRecord, TaskRequest, TaskResponse, taskDeviceId, taskRequest, taskResponse } from './contract';
import { TaskCatalogCandidateSource, verifyTaskCatalogCandidates } from './catalog-candidate';
import { snapshotRequest, snapshotResponse, TaskSnapshotRequest } from './snapshot-contract';
import {carrierApi,TaskCarrierChoice,TaskCarrierCheckpoint,TaskOperationDeadline,assertTaskOperation,taskOperationDeadline} from './task-carrier-context';
import {TaskCarrierJournalRecord,newTaskCarrierJournal,parseTaskCarrierJournal} from './task-carrier-journal';

export interface TaskApiTiming {
  operation: TaskRequest['operation'];
  index?: number | null;
  phase: 'pace' | 'http' | 'validate' | 'server';
  durationMs: number;
  status: 'ok' | 'error';
  detail?: string;
}
export type TaskTimingObserver = (timing: TaskApiTiming) => void;
// A local HTTP-start observation, not proof of Broker delivery or device receipt.
export interface TaskApi { execute(id: string, request: TaskRequest, signal: AbortSignal, onDispatch?: () => void, onTiming?: TaskTimingObserver): Promise<TaskResponse>;
  supportsSnapshot?(id: string): boolean;
  snapshot?(id: string, request: TaskSnapshotRequest, signal: AbortSignal, onTiming?: TaskTimingObserver): Promise<unknown>;
}
function notifyDispatch(callback?: () => void): void {
  try { callback?.(); } catch { /* Diagnostics must not change request or journal outcomes. */ }
}
export class HttpTaskApi implements TaskApi {
  private readonly completedAt: number[] = [];
  private cooldownAt = 0;
  private active = false;
  private brokerPacedRead?: { id: string; signal: AbortSignal };
  constructor(private readonly http: HttpClient, private readonly snapshotProfile: (id: string) => boolean = () => false) {}
  supportsSnapshot(id: string): boolean { taskDeviceId(id); return this.snapshotProfile(id) === true; }
  execute(id: string, request: TaskRequest, signal: AbortSignal, onDispatch?: () => void, onTiming?: TaskTimingObserver): Promise<TaskResponse> {
    return this.exchange(id, request, signal, onDispatch, onTiming) as Promise<TaskResponse>;
  }
  snapshot(id: string, request: TaskSnapshotRequest, signal: AbortSignal, onTiming?: TaskTimingObserver): Promise<unknown> {
    if (!this.supportsSnapshot(id)) return Promise.reject(Error('TASK_SNAPSHOT_DISABLED'));
    const owned = snapshotRequest(request);
    return this.exchange(id, { contract: 'device-tasks/1', operation: 'catalog', requestId: owned.catalogRequestId, fingerprint: null, index: null }, signal, undefined, onTiming, owned);
  }
  private async exchange(id: string, request: TaskRequest, signal: AbortSignal, onDispatch?: () => void, onTiming?: TaskTimingObserver, snapshot?: TaskSnapshotRequest): Promise<unknown> {
    signal.throwIfAborted(); taskDeviceId(id);
    const owned = taskRequest(request);
    const report = (phase: TaskApiTiming['phase'], started: number, status: TaskApiTiming['status'], detail?: string, durationMs?: number) => {
      try { onTiming?.({ operation: owned.operation, ...('index' in owned ? { index: owned.index } : {}),
        phase, durationMs: durationMs ?? Math.max(0, performance.now() - started), status, ...(detail ? { detail } : {}) }); }
      catch { /* Diagnostics cannot alter the request or its journal. */ }
    };
    const serverNames = new Set(['auth', 'rate', 'body', 'target', 'connection', 'prepare', 'prepare-exchange',
      'recheck', 'issue', 'commit-exchange', 'accept', 'total']);
    // The normal Gateway prefixes its fixed metrics; keep the UI's exchange labels.
    const gatewayNames = new Map([
      ['task_http', 'http-total'], ['task_owner', 'target'], ['task_connection', 'connection'],
      ['task_prepare', 'prepare'], ['task_challenge', 'prepare-exchange'],
      ['task_challenge_context', 'challenge-context'], ['task_issue', 'issue'],
      ['task_grant_context', 'grant-context'], ['task_commit', 'commit-exchange'],
      ['task_result_context', 'result-context'], ['task_verify_result', 'accept'],
      ['task_confirmation', 'confirmation'], ['task_cleanup', 'cleanup'], ['task_total', 'total'],
    ]);
    const reportServer = (value: string | null) => {
      for (const part of (value ?? '').slice(0, 4096).split(',').slice(0, 48)) {
        const metric = /^\s*([a-z][a-z_-]*);dur=(\d+(?:\.\d+)?)\s*$/.exec(part);
        if (metric && (serverNames.has(metric[1]) || gatewayNames.has(metric[1])) && Number(metric[2]) <= 20000)
          report('server', 0, 'ok', gatewayNames.get(metric[1]) ?? metric[1], Number(metric[2]));
      }
    };
    if (this.active) throw new Error('TASK_BUSY');
    this.active = true;
    const isRead = owned.operation === 'read' || owned.operation === 'catalog';
    const brokerPaced = isRead && this.brokerPacedRead?.id === id && this.brokerPacedRead.signal === signal;
    this.brokerPacedRead = undefined;
    let sent = false, verified = false;
    try {
      // A fresh one-use hint delegates only this read to the Broker's unchanged
      // quota/confirmation gate. Legacy requests and writes retain completion-
      // anchored pacing; an uncertain outcome always retains its cooldown.
      const pacedAt = performance.now();
      const delay = Math.max(this.cooldownAt,
        !brokerPaced && this.completedAt.length === 2 ? this.completedAt[0] + 1100 : 0) - pacedAt;
      try {
        if (delay > 0) await firstValueFrom(timer(delay).pipe(takeUntil(fromEvent(signal, 'abort'))));
        signal.throwIfAborted(); report('pace', pacedAt, 'ok');
      } catch (error) { report('pace', pacedAt, 'error'); throw error; }
      signal.throwIfAborted(); notifyDispatch(onDispatch);
      signal.throwIfAborted();
      const sentAt = performance.now(); sent = true;
      let response;
      try {
        response = await firstValueFrom(this.http.post<{ status: number; data: unknown }>(
          snapshot ? API.DEVICE_V2.TASK_SNAPSHOT(id) : API.DEVICE_V2.TASKS(id), snapshot ?? owned, { observe: 'response' },
        ).pipe(timeout(20000), takeUntil(fromEvent(signal, 'abort'))));
        report('http', sentAt, 'ok'); reportServer(response.headers.get('Server-Timing'));
      } catch (error) {
        report('http', sentAt, 'error');
        if (error instanceof HttpErrorResponse) reportServer(error.headers.get('Server-Timing'));
        throw error;
      }
      signal.throwIfAborted();
      const validatedAt = performance.now();
      try {
        if (response.status !== 200 || response.body?.status !== 200
          || !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('Cache-Control') ?? '')) throw new Error('TASK_RESPONSE_INVALID');
        const wire = snapshot ? JSON.parse(JSON.stringify(response.body.data)) : undefined;
        const result = snapshot ? await snapshotResponse(wire, id, snapshot) : taskResponse(response.body.data, id, owned);
        signal.throwIfAborted(); verified = true;
        if (!snapshot && isRead && 'evidence' in result && result.evidence === 'fresh' && response.headers.get('X-Blinker-Task-Read-Pacing') === 'broker-v1')
          this.brokerPacedRead = { id, signal };
        report('validate', validatedAt, 'ok'); return snapshot ? wire : result;
      } catch (error) { report('validate', validatedAt, 'error'); throw error; }
    } finally {
      if (sent) {
        const completed = performance.now();
        this.completedAt.push(completed);
        if (this.completedAt.length > 2) this.completedAt.shift();
        if (!verified) this.cooldownAt = completed + 1100;
      }
      this.active = false;
    }
  }
}

export interface TaskPendingState {
  pending?: TaskRequest;
  authority?: TaskRequest;
  held: boolean;
  carrierRecord?:TaskCarrierJournalRecord;
}
type TaskTable = { revision: number; records: TaskRecord[] };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
// One unresolved management intent plus at most one explicit authority recovery
// per account/device, atomically stored in the same record. This is not a retry
// queue: no background work, auto-Start, revision refresh or transport fallback.
// Storage contains typed intent only, never a DeviceKey, Grant or session token.
export class DeviceTaskClient {
  private readonly active = new Set<string>();
  private readonly storagePending = new Set<string>();
  // Only complete, authenticated capability targets live here. A cache hit
  // still requires fresh metadata; task tables, grants and receipts never do.
  private readonly catalogs = new Map<string, TaskCatalog>();
  private catalogScope?: string;
  private catalogGeneration = 0;
  constructor(private readonly api: TaskApi, private readonly storage: IntentStorage,
    private readonly context: () => DeviceV2AccountContext,
    private readonly random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(16)),
    private readonly catalogCandidates?: TaskCatalogCandidateSource) {}

  async pending(id: string): Promise<TaskRequest | undefined> {
    return (await this.inspect(id)).pending;
  }

  carrierFor(id:string):'cloud-v1'|'ble-typed-v3'{return carrierApi(this.api)?.selectCarrier(id,this.capture())??'cloud-v1';}
  async inspect(id: string): Promise<TaskPendingState> {
    const account = this.capture(), key = this.key(account, id);
    const value = await this.load(key); this.assertAccount(account); return value;
  }
  // Only the explicit UI decision after a fresh table read calls this. It
  // releases the local intent, NOT the remote task/request or its execution.
  async forgetPending(id: string, expected: TaskPendingState): Promise<void> {
    const account = this.capture(), key = this.key(account, id);
    await this.exclusive(key, async () => {
      if (!expected.pending || !same(await this.load(key), expected)) throw new Error('TASK_JOURNAL_CHANGED');
      this.assertAccount(account);
      if(expected.carrierRecord){const raw=await this.storage.getItem(key);this.assertAccount(account);if(!raw||!same(parseTaskCarrierJournal(raw),expected.carrierRecord)
        ||!this.storage.compareAndSet||!await this.storage.compareAndSet(key,raw,null))throw Error('TASK_JOURNAL_CHANGED');}
      else await this.storage.removeItem(key);
      this.assertAccount(account);
    });
  }
  async submit(id: string, intent: Exclude<TaskIntent, { operation: 'read' | 'catalog' }>, signal = new AbortController().signal, onDispatch?: () => void, onTiming?: TaskTimingObserver): Promise<TaskResponse> {
    signal.throwIfAborted();
    const account = this.capture(), key = this.key(account, id);
    // Own the device slot BEFORE async storage. Never race two new intents.
    const routed=carrierApi(this.api),deadline=taskOperationDeadline(),ble=routed?.selectCarrier(id,account)==='ble-typed-v3';
    const initial=ble?routed!.captureCarrier(id,account,deadline):undefined;initial?.assertCurrent();
    const request = taskRequest({ ...intent, contract: 'device-tasks/1', requestId: base64UrlEncode(this.random()) });
    return this.exclusive(key, async () => {
      if ((await (ble?this.storageWithin(key,deadline,signal,()=>this.load(key)):this.load(key))).pending) throw new Error('TASK_PENDING_INTENT');
      signal.throwIfAborted(); this.assertAccount(account);
      if(ble){
        initial!.assertCurrent();
        assertTaskOperation(deadline,signal);
        const selected=await routed!.prepareCarrier(id,account,deadline,'single',signal,async()=>{
          const state=await this.storageWithin(key,deadline,signal,()=>this.load(key));this.assertAccount(account);assertTaskOperation(deadline,signal);
          if(state.pending||state.authority||state.held)throw Error('TASK_RENEWAL_BLOCKED');
        },initial);
        try{
        if(!this.storage.compareAndSet)throw Error('TASK_JOURNAL_UNAVAILABLE');
        const record=newTaskCarrierJournal(request);
        if(!await this.storageWithin(key,deadline,signal,()=>this.storage.compareAndSet!(key,null,JSON.stringify(record))))throw Error('TASK_PENDING_INTENT');
        this.assertAccount(account);assertTaskOperation(selected.deadline,signal);
        return await this.sendBle(account,key,id,request,signal,'pending',selected,onDispatch,onTiming);
        }finally{selected.nonceReservation?.release();}
      }
      // The storage port must resolve only after its durable commit, not a JS cache write.
      await this.storage.setItem(key, JSON.stringify(request));
      return this.send(account, key, id, request, signal, 'pending', onDispatch, onTiming);
    });
  }
  async retry(id: string, signal = new AbortController().signal, onDispatch?: () => void, onTiming?: TaskTimingObserver): Promise<TaskResponse> {
    signal.throwIfAborted();
    const account = this.capture(), key = this.key(account, id);
    return this.exclusive(key, async () => {
      const state = await this.load(key);
      if (!state.pending) throw new Error('TASK_NO_PENDING_INTENT');
      if(state.carrierRecord){const selected=carrierApi(this.api)?.captureCarrier(id,account);if(!selected||selected.carrier!=='ble-typed-v3')throw Error('TASK_CARRIER_CHANGED');
        return this.sendBle(account,key,id,state.pending,signal,'pending',selected,onDispatch,onTiming,true);}
      if (state.held) throw new Error('TASK_INTENT_HELD');
      return this.send(account, key, id, state.pending, signal, 'pending', onDispatch, onTiming);
    });
  }
  // Called only after an explicit UI confirmation of authority recovery. Freeze
  // the old write BEFORE I/O; a new Key must never silently resubmit it. Failed
  // sync resumes its own exact ID, including after process/account recreation.
  async synchronizeAuthority(id: string, expected: TaskPendingState, signal = new AbortController().signal, onDispatch?: () => void, onTiming?: TaskTimingObserver): Promise<TaskResponse> {
    signal.throwIfAborted();
    const account = this.capture(), key = this.key(account, id);
    return this.exclusive(key, async () => {
      const state = await this.load(key);
      if (!state.pending || !same(state, expected)) throw new Error('TASK_JOURNAL_CHANGED');
      if(state.carrierRecord){
        const api=carrierApi(this.api),selected=api?.captureCarrier(id,account);if(!selected||selected.carrier!=='ble-typed-v3')throw Error('TASK_CARRIER_CHANGED');
        const raw=await this.storage.getItem(key);this.assertAccount(account);if(!raw||!this.storage.compareAndSet)throw Error('TASK_JOURNAL_UNAVAILABLE');
        let record=parseTaskCarrierJournal(raw),recover=!!record.authority;
        if(!record.authority){const authority=taskRequest({contract:'device-tasks/1',operation:'initialize',requestId:base64UrlEncode(this.random())});
          if(authority.requestId===record.pending.requestId)throw Error('TASK_JOURNAL_CHANGED');record={...record,authority};
          if(!await this.storage.compareAndSet(key,raw,JSON.stringify(record)))throw Error('TASK_JOURNAL_CHANGED');}
        this.clearCatalogs();return this.sendBle(account,key,id,record.authority!,signal,'authority',selected,onDispatch,onTiming,recover);
      }
      if (!state.authority) {
        const authority = taskRequest({ contract: 'device-tasks/1', operation: 'initialize', requestId: base64UrlEncode(this.random()) });
        if (authority.requestId === state.pending.requestId) throw new Error('TASK_JOURNAL_CHANGED');
        state.authority = authority; state.held = true;
        signal.throwIfAborted(); this.assertAccount(account);
        await this.saveRecovery(key, state);
      }
      return this.send(account, key, id, state.authority, signal, 'authority', onDispatch, onTiming);
    });
  }
  async read(id: string, expectedRevision = 0, index: number | null = null, signal = new AbortController().signal, onTiming?: TaskTimingObserver): Promise<TaskResponse> {
    // Fresh independent query does not clear or alter an unresolved write.
    return this.query(id, { operation: 'read', expectedRevision, index }, signal, onTiming);
  }
  async catalog(id: string, signal = new AbortController().signal): Promise<TaskCatalog> {
    const account = this.capture(), { catalog } = await this.readCatalog(id, signal);
    signal.throwIfAborted(); this.assertAccount(account);
    return catalog;
  }
  // Catalog/Target already authenticate the current table header. Keep that
  // header local to this read, never in the capability cache or mutation path.
  async snapshot(id: string, signal = new AbortController().signal, onTiming?: TaskTimingObserver): Promise<{ catalog: TaskCatalog; table: TaskTable }> {
    signal.throwIfAborted();
    const selectedAccount = this.capture(), selectedKey = this.key(selectedAccount, id);
    const routed=carrierApi(this.api),deadline=taskOperationDeadline(),ble=routed?.selectCarrier(id,selectedAccount)==='ble-typed-v3';
    const initial=ble?routed!.captureCarrier(id,selectedAccount,deadline):undefined;initial?.assertCurrent();
    if(ble)return this.exclusive(selectedKey,async()=>{
      assertTaskOperation(deadline,signal);
      const selected=await routed!.prepareCarrier(id,selectedAccount,deadline,'snapshot',signal,async()=>{
        const state=await this.storageWithin(selectedKey,deadline,signal,()=>this.load(selectedKey));this.assertAccount(selectedAccount);assertTaskOperation(deadline,signal);
        if(state.pending||state.authority||state.held)throw Error('TASK_RENEWAL_BLOCKED');
      },initial);
      try{const result=await routed!.snapshotCarrier(selected,signal,onTiming);this.assertAccount(selectedAccount);assertTaskOperation(deadline,signal);return result;}
      finally{selected.nonceReservation?.release();}
    });
    if (this.api.supportsSnapshot?.(id) === true) {
      return this.exclusive(selectedKey, async () => {
        const generation = this.catalogGeneration;
        const current = () => { signal.throwIfAborted(); this.assertAccount(selectedAccount); if (generation !== this.catalogGeneration) throw Error('TASK_CATALOG_CHANGED'); };
        current();
        try {
          const candidates: TaskCatalog['targets'][] = [];
          const cached = this.catalogs.get(selectedKey); if (cached) candidates.push(cached.targets);
          if (this.catalogCandidates) {
            let source: unknown;
            let cancelled: (() => void) | undefined;
            try { source = await Promise.race([Promise.resolve(this.catalogCandidates(id, signal)), new Promise<never>((_, reject) => { cancelled = () => reject(signal.reason ?? Error('TASK_CANCELLED')); signal.addEventListener('abort', cancelled, { once: true }); if (signal.aborted) cancelled(); })]); }
            catch { /* Optional optimization only; current() preserves cancellation/account fences. */ }
            finally { if (cancelled) signal.removeEventListener('abort', cancelled); }
            current();
            if (Array.isArray(source)) for (const candidate of source.slice(0, 8)) {
              try { const normalized = snapshotRequest({ contract: 'device-task-snapshot/1', requestId: 'AQEBAQEBAQEBAQEBAQEBAQ', catalogRequestId: 'AgICAgICAgICAgICAgICAg', listRequestId: 'AwMDAwMDAwMDAwMDAwMDAw', catalogCandidates: [candidate] }); if (candidates.length < 8) candidates.push(normalized.catalogCandidates[0]); } catch { /* Invalid candidate is a miss. */ }
            }
          }
          current();
          const body = { contract: 'device-task-snapshot/1', requestId: base64UrlEncode(this.random()), catalogRequestId: base64UrlEncode(this.random()), listRequestId: base64UrlEncode(this.random()), catalogCandidates: candidates };
          while (new TextEncoder().encode(JSON.stringify(body)).length > 8192 && candidates.length) candidates.pop();
          const request = snapshotRequest(body);
          if (!this.api.snapshot) throw Error('TASK_SNAPSHOT_UNAVAILABLE');
          const wire = await this.api.snapshot(id, request, signal, onTiming); current();
          const result = await snapshotResponse(wire, id, request); current();
          this.rememberCatalog(selectedKey, result.catalog); return result;
        } catch (error) { this.catalogs.delete(selectedKey); throw error; }
      });
    }
    const account = this.capture(), { catalog, revision, count } = await this.readCatalog(id, signal, onTiming);
    signal.throwIfAborted(); this.assertAccount(account);
    const table = await this.readRecords(id, revision, count, signal, account, onTiming);
    signal.throwIfAborted(); this.assertAccount(account);
    return { catalog, table };
  }
  private async readCatalog(id: string, signal: AbortSignal, onTiming?: TaskTimingObserver): Promise<{ catalog: TaskCatalog; revision: number; count: number }> {
    const account = this.capture(), key = this.key(account, id), generation = this.catalogGeneration;
    try {
      const metadata = await this.query(id, { operation: 'catalog', fingerprint: null, index: null }, signal, onTiming);
      signal.throwIfAborted();
      this.assertAccount(account);
      if (metadata.evidence !== 'fresh' || metadata.result?.kind !== 'catalog') throw new Error('TASK_CATALOG_UNAVAILABLE');
      const { capacity, total, fingerprint } = metadata.result, cached = this.catalogs.get(key);
      let { tableRevision: revision, count } = metadata.result;
      if (cached?.capacity === capacity && cached.fingerprint === fingerprint && cached.targets.length === total) {
        this.rememberCatalog(key, cached); return { catalog: cached, revision, count };
      }
      this.catalogs.delete(key);
      if (this.catalogCandidates) {
        const current = () => {
          signal.throwIfAborted(); this.assertAccount(account);
          if (generation !== this.catalogGeneration) throw new Error('TASK_CATALOG_CHANGED');
        };
        let candidates: unknown;
        let cancelled: (() => void) | undefined;
        try {
          candidates = await Promise.race([
            Promise.resolve(this.catalogCandidates(id, signal)),
            new Promise<never>((_, reject) => {
              cancelled = () => reject(signal.reason ?? new Error('TASK_CANCELLED'));
              signal.addEventListener('abort', cancelled, { once: true });
              if (signal.aborted) cancelled();
            }),
          ]);
        } catch { /* Optional source miss; current() still rejects cancellation/account changes. */ }
        finally { if (cancelled) signal.removeEventListener('abort', cancelled); }
        current();
        const matched = await verifyTaskCatalogCandidates(candidates, { capacity, total, fingerprint });
        current();
        if (matched) {
          const catalog = Object.freeze({ capacity, fingerprint, targets: matched });
          this.rememberCatalog(key, catalog); return { catalog, revision, count };
        }
      }
      const targets: Array<TaskCatalog['targets'][number]> = [];
      for (let index = 0; index < total; ++index) {
        const response = await this.query(id, { operation: 'catalog', fingerprint, index }, signal, onTiming);
        this.assertAccount(account);
        const page = response.result;
        if (response.evidence !== 'fresh' || page?.kind !== 'target' || page.total !== total || page.capacity !== capacity
          || targets.some(target => target.key === page.key)) throw new Error('TASK_CATALOG_INVALID');
        targets.push(Object.freeze({ key: page.key, valueType: page.valueType }));
        // The directory may take several pages. Anchor rows at its latest
        // authenticated header, not the earlier metadata or a cached header.
        revision = page.tableRevision; count = page.count;
      }
      signal.throwIfAborted(); this.assertAccount(account);
      const catalog = Object.freeze({ capacity, fingerprint, targets: Object.freeze(targets) });
      if (generation === this.catalogGeneration) this.rememberCatalog(key, catalog);
      return { catalog, revision, count };
    } catch (error) {
      // A failed/cancelled validation cannot turn the last complete directory
      // into an implicit fallback, nor expose a partially collected new one.
      this.catalogs.delete(key); throw error;
    }
  }
  async table(id: string, signal = new AbortController().signal): Promise<TaskTable> {
    const selectedAccount=this.capture(),routed=carrierApi(this.api);
    if(routed?.selectCarrier(id,selectedAccount)==='ble-typed-v3')return (await this.snapshot(id,signal)).table;
    const account = this.capture(), response = await this.read(id, 0, null, signal);
    this.assertAccount(account);
    const metadata = response.result;
    if (response.evidence !== 'fresh' || metadata?.kind !== 'metadata') throw new Error('TASK_TABLE_UNAVAILABLE');
    return this.readRecords(id, metadata.tableRevision, metadata.count, signal, account);
  }
  private async readRecords(id: string, revision: number, count: number, signal: AbortSignal, account: DeviceV2AccountContext, onTiming?: TaskTimingObserver): Promise<TaskTable> {
    const records: TaskRecord[] = [];
    for (let index = 0; index < count; ++index) {
      const response = await this.read(id, revision, index, signal, onTiming);
      this.assertAccount(account);
      const page = response.result;
      if (response.evidence !== 'fresh' || page?.kind !== 'record' || page.count !== count
        || records.some(record => record.taskId === page.record.taskId)) throw new Error('TASK_TABLE_CHANGED');
      records.push(page.record);
    }
    signal.throwIfAborted(); this.assertAccount(account);
    return { revision, records };
  }
  private query(id: string, intent: Extract<TaskIntent, { operation: 'read' | 'catalog' }>, signal: AbortSignal, onTiming?: TaskTimingObserver): Promise<TaskResponse> {
    signal.throwIfAborted();
    const account = this.capture(), key = this.key(account, id);
    const request = taskRequest({ contract: 'device-tasks/1', requestId: base64UrlEncode(this.random()), ...intent });
    const routed=carrierApi(this.api),deadline=taskOperationDeadline(),ble=routed?.selectCarrier(id,account)==='ble-typed-v3';
    const initial=ble?routed!.captureCarrier(id,account,deadline):undefined;initial?.assertCurrent();
    if(ble)return this.exclusive(key,async()=>{
      assertTaskOperation(deadline,signal);
      const selected=await routed!.prepareCarrier(id,account,deadline,'single',signal,async()=>{
        const state=await this.storageWithin(key,deadline,signal,()=>this.load(key));this.assertAccount(account);assertTaskOperation(deadline,signal);
        if(state.pending||state.authority||state.held)throw Error('TASK_RENEWAL_BLOCKED');
      },initial);
      try{const response=taskResponse(await routed!.executeCarrier(selected,request,signal,undefined,onTiming),id,request);
      this.assertAccount(account);assertTaskOperation(deadline,signal);return response;}
      finally{selected.nonceReservation?.release();}
    });
    return this.exclusive(key, () => this.send(account, key, id, request, signal, undefined, undefined, onTiming));
  }
  private async exclusive<T>(key: string, action: () => Promise<T>): Promise<T> {
    if (this.active.has(key)||this.storagePending.has(key)) throw new Error('TASK_BUSY');
    this.active.add(key);
    try { return await action(); } finally { this.active.delete(key); }
  }
  private storageWithin<T>(key:string,deadline:TaskOperationDeadline,signal:AbortSignal,work:()=>Promise<T>):Promise<T>{
    assertTaskOperation(deadline,signal);
    if(this.storagePending.has(key))throw Error('TASK_JOURNAL_SETTLEMENT_UNKNOWN');
    this.storagePending.add(key);
    // Timeout is caller publication only, never cancellation of an IDB commit.
    // Keep the key fenced until its real storage promise settles successfully.
    return new Promise<T>((resolve,reject)=>{
      let done=false,timer:ReturnType<typeof setTimeout>|undefined;
      const clean=()=>{clearTimeout(timer);signal.removeEventListener('abort',stop);};
      const stop=()=>{if(done)return;done=true;clean();reject(Error(signal.aborted?'TASK_CANCELLED':'TASK_DEADLINE_EXPIRED'));};
      const arm=()=>{const n=Math.min(deadline.wall-Date.now(),deadline.monotonic-performance.now());
        if(n<=0||signal.aborted){stop();return;}timer=setTimeout(arm,Math.max(1,n));};
      signal.addEventListener('abort',stop,{once:true});arm();
      const task=Promise.resolve().then(()=>{assertTaskOperation(deadline,signal);return work();});
      void task.then(value=>{
        this.storagePending.delete(key);
        if(done)return;
        try{assertTaskOperation(deadline,signal);done=true;clean();resolve(value);}catch{stop();}
      },error=>{
        if(done)return; // late rejection has unknown durable outcome, retain fence
        this.storagePending.delete(key);done=true;clean();reject(error);
      });
    });
  }
  private async send(account: DeviceV2AccountContext, key: string, id: string, request: TaskRequest, signal: AbortSignal, lane?: 'pending' | 'authority', onDispatch?: () => void, onTiming?: TaskTimingObserver): Promise<TaskResponse> {
      const before = lane ? await this.load(key) : undefined;
      if (lane && (!same(before?.[lane], request) || (lane === 'pending' && before?.held))) throw new Error('TASK_JOURNAL_CHANGED');
      signal.throwIfAborted(); this.assertAccount(account);
      // An authority operation may alter device access even when its outcome
      // is unknown. Forget display targets, never the durable intent, and keep
      // an older in-flight directory from repopulating the cache afterwards.
      if (request.operation === 'initialize') this.clearCatalogs();
      const routed=carrierApi(this.api);
      const response = taskResponse(await (routed?routed.executeCloud(id,request,signal,onDispatch ? () => notifyDispatch(onDispatch) : undefined,onTiming):this.api.execute(id, request, signal,
        onDispatch ? () => notifyDispatch(onDispatch) : undefined, onTiming)), id, request);
      signal.throwIfAborted(); this.assertAccount(account);
      if (lane) {
        const retained = await this.load(key);
        if (!same(retained, before)) throw new Error('TASK_JOURNAL_CHANGED');
        signal.throwIfAborted(); this.assertAccount(account);
        if (lane === 'authority') await this.saveRecovery(key, { ...retained, authority: undefined });
        else await this.storage.removeItem(key);
        signal.throwIfAborted(); this.assertAccount(account);
      }
      return response;
  }
  private async sendBle(account:DeviceV2AccountContext,key:string,id:string,request:TaskRequest,signal:AbortSignal,lane:'pending'|'authority',selected:TaskCarrierChoice,
    onDispatch?:()=>void,onTiming?:TaskTimingObserver,recovery=false):Promise<TaskResponse>{
    const api=carrierApi(this.api);if(!api||selected.carrier!=='ble-typed-v3'||!this.storage.compareAndSet)throw Error('TASK_CARRIER_CHANGED');
    let text=await this.storage.getItem(key);this.assertAccount(account);if(text===null)throw Error('TASK_JOURNAL_CHANGED');
    let record=parseTaskCarrierJournal(text);if(!same(lane==='pending'?record.pending:record.authority,request))throw Error('TASK_JOURNAL_CHANGED');
    const owner=this;
    const checkpoint:TaskCarrierCheckpoint={get original(){return record;},async update(next){
      owner.assertAccount(account);selected.assertCurrent();assertTaskOperation(selected.deadline,signal);
      const checked=parseTaskCarrierJournal(JSON.stringify(next));if(!same(checked.pending,record.pending)||!same(checked.authority,record.authority))throw Error('TASK_JOURNAL_CHANGED');
      const encoded=JSON.stringify(checked);if(!await owner.storage.compareAndSet!(key,text,encoded))throw Error('TASK_JOURNAL_CHANGED');
      text=encoded;record=checked;owner.assertAccount(account);selected.assertCurrent();assertTaskOperation(selected.deadline,signal);
    }};
    if(request.operation==='initialize')this.clearCatalogs();
    const response=taskResponse(await (recovery?api.recoverCarrier(selected,record,signal,lane==='authority'):
      api.executeCarrier(selected,request,signal,onDispatch?()=>notifyDispatch(onDispatch):undefined,onTiming,checkpoint,lane==='authority')),id,request);
    this.assertAccount(account);selected.assertCurrent();assertTaskOperation(selected.deadline,signal);
    const next=lane==='authority'?JSON.stringify({...record,authority:null,checkpoints:{...record.checkpoints,authority:null}}):null;
    if(!await this.storage.compareAndSet(key,text,next))throw Error('TASK_JOURNAL_CHANGED');
    this.assertAccount(account);selected.assertCurrent();assertTaskOperation(selected.deadline,signal);return response;
  }
  private async saveRecovery(key: string, state: TaskPendingState): Promise<void> {
    await this.storage.setItem(key, JSON.stringify({ format: 'task-recovery/1', pending: state.pending, authority: state.authority ?? null }));
  }
  private async load(key: string): Promise<TaskPendingState> {
    const text = await this.storage.getItem(key);
    if (text === null) return { held: false };
    if(text.length<=8192&&JSON.parse(text)?.format==='task-carrier/3'){
      const record=parseTaskCarrierJournal(text);return {pending:record.pending,authority:record.authority??undefined,held:true,carrierRecord:record};
    }
    if (text.length > 2048) throw new Error('TASK_JOURNAL_CORRUPT');
    const value = JSON.parse(text);
    if (value?.format === 'task-recovery/1') {
      if (Object.keys(value).length !== 3 || !Object.hasOwn(value, 'pending') || !Object.hasOwn(value, 'authority')) throw new Error('TASK_JOURNAL_CORRUPT');
      const pending = this.writeRequest(value.pending);
      const authority = value.authority === null ? undefined : taskRequest(value.authority);
      if (authority && (authority.operation !== 'initialize' || authority.requestId === pending.requestId)) throw new Error('TASK_JOURNAL_CORRUPT');
      return { pending, authority, held: true };
    }
    // Existing single-intent journals remain readable; no startup rewrite.
    return { pending: this.writeRequest(value), held: false };
  }
  private writeRequest(value: unknown): TaskRequest {
    const request = taskRequest(value);
    if (request.operation === 'read' || request.operation === 'catalog') throw new Error('TASK_JOURNAL_CORRUPT');
    return request;
  }
  private capture(): DeviceV2AccountContext {
    const c = { ...this.context() }; validateDeviceV2AccountScope(c);
    if (c.authority !== API.BASE_URL || !Number.isSafeInteger(c.sessionEpoch) || c.sessionEpoch < 0) throw new Error('TASK_ACCOUNT_INVALID');
    const scope = JSON.stringify([c.authority, c.accountId, c.sessionEpoch]);
    if (scope !== this.catalogScope) { this.clearCatalogs(); this.catalogScope = scope; }
    return c;
  }
  private clearCatalogs(): void { this.catalogs.clear(); ++this.catalogGeneration; }
  private rememberCatalog(key: string, catalog: TaskCatalog): void {
    this.catalogs.delete(key); this.catalogs.set(key, catalog);
    if (this.catalogs.size > 8) this.catalogs.delete(this.catalogs.keys().next().value!);
  }
  private key(account: DeviceV2AccountContext, id: string): string {
    taskDeviceId(id); return deviceV2AccountStoragePrefix('blinker_task_intent_', account) + id;
  }
  private assertAccount(expected: DeviceV2AccountContext): void {
    const c = this.capture();
    if (c.accountId !== expected.accountId || c.authority !== expected.authority || c.sessionEpoch !== expected.sessionEpoch) throw new Error('TASK_ACCOUNT_CHANGED');
  }
}
