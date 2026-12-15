const secureValues = vi.hoisted(() => new Map<string, string>());

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
}));

vi.mock('@aparajita/capacitor-secure-storage', () => ({
  SecureStorage: {
    keys: vi.fn(async () => [...secureValues.keys()]),
    getItem: vi.fn(async (key: string) => secureValues.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      secureValues.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      secureValues.delete(key);
    }),
  },
}));

import {
  BleControllerCredential,
  CapacitorBleControllerCredentialStore,
} from './credential-store';
import { base64UrlEncode } from './wire';
import {UnoCompletion} from './uno-completion';
import {BleDirectClient} from './client';

describe('BLE controller credential storage', () => {
  const unoFixture=():BleControllerCredential=>{
    const b=(n:number,v=1)=>new Uint8Array(n).fill(v),enc=(n:number,v=1)=>base64UrlEncode(b(n,v));
    return {source:'enrollment',state:'pending',unoFirstSetup:true,logicalDeviceId:'ble_'+enc(16),deviceInstanceId:b(16),controllerId:b(16,5),accessEpoch:7,credentialVersion:1,permissions:15,controllerSecret:b(32,9),intentId:b(16,10),commitId:b(16,11),receipt:b(32,12),unoCompletion:{type:'uno-wifi-admin-device-proof-v1',deviceProofVerified:true,deviceInstanceId:enc(16),setupSessionId:enc(16,2),setupSessionLocator:enc(8,3),noiseTranscriptHash:enc(32,4),controllerId:enc(16,5),accessEpoch:7,credentialVersion:1,permissions:15,clientNonce:enc(16,6),deviceNonce:enc(16,7),purpose:1,deviceProof:enc(32,8)}};
  };
  it.each([false,true])('native active write retires late; queued replacement=%s survives conditional pending cleanup',async replacement=>{
    const value=unoFixture(),store=new CapacitorBleControllerCredentialStore(()=>accountA);await store.save(value);
    const native=await import('@aparajita/capacitor-secure-storage');let finish!:()=>void;
    vi.mocked(native.SecureStorage.setItem).mockImplementationOnce(async(k,v)=>{await new Promise<void>(r=>finish=r);secureValues.set(k,v as string);});
    let retired=false;const activation=store.activateUno(value,()=>{if(retired)throw Error('retired');});
    const rejection=expect(activation).rejects.toThrow();await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
    let replacementWrite:Promise<void>|undefined;const newer={...value,controllerId:new Uint8Array(16).fill(33),unoFirstSetup:undefined,unoCompletion:undefined,controllerSecret:new Uint8Array(32).fill(33)};
    const blockedRead=store.load(value.logicalDeviceId);const blocked=expect(blockedRead).rejects.toThrow();
    if(replacement)replacementWrite=store.save(newer);else retired=true;
    finish();await rejection;await blocked;await replacementWrite;
    const loaded=await store.load(value.logicalDeviceId);expect(loaded!.state).toBe('pending');expect(loaded!.controllerId[0]).toBe(replacement?33:5);
    expect(loaded!.controllerSecret[0]).toBe(replacement?33:9);
  });
  it('read of A cannot borrow revision of replacement B while native get is pending',async()=>{
    const value=unoFixture(),store=new CapacitorBleControllerCredentialStore(()=>accountA);await store.save(value);
    const native=await import('@aparajita/capacitor-secure-storage');const old=[...secureValues.values()][0]!;let finish!:(s:string)=>void;
    vi.mocked(native.SecureStorage.getItem).mockImplementationOnce(async()=>await new Promise<string>(r=>finish=r));
    const reading=store.load(value.logicalDeviceId);const rejected=expect(reading).rejects.toThrow('BLE_DIRECT_CREDENTIAL_SCOPE_CHANGED');await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
    await store.save({...value,controllerId:new Uint8Array(16).fill(44),unoFirstSetup:undefined,unoCompletion:undefined,controllerSecret:new Uint8Array(32).fill(44)});finish(old);await rejected;
    expect((await store.load(value.logicalDeviceId))!.controllerSecret[0]).toBe(44);
  });
  it.each(['abort','deadline'])('real client + serializer late native activation after %s stays pending after settlement',async mode=>{
    const value=unoFixture(),store=new CapacitorBleControllerCredentialStore(()=>accountA);await store.save(value);
    const native=await import('@aparajita/capacitor-secure-storage');let finish!:()=>void;
    vi.mocked(native.SecureStorage.setItem).mockImplementationOnce(async(k,v)=>{await new Promise<void>(r=>finish=r);secureValues.set(k,v as string);});
    const api={commit:vi.fn(async()=>({logicalDeviceId:value.logicalDeviceId,accessEpoch:7,controllerId:value.controllerId.slice(),state:'active',replayed:true,presenceKeyVersion:1}))};
    const client=new BleDirectClient({} as any,api as any,store),abort=new AbortController();
    if(mode==='deadline')vi.useFakeTimers();
    try{
      const result=client.coordinateUno(value.logicalDeviceId,()=>{},abort.signal);const rejected=expect(result).rejects.toThrow('UNO_COORDINATION_UNKNOWN');
      for(let i=0;i<40;i++)await Promise.resolve();expect(finish).toBeTypeOf('function');
      if(mode==='abort')abort.abort();else await vi.advanceTimersByTimeAsync(15001);await rejected;
      const reading=store.load(value.logicalDeviceId);const uncertain=expect(reading).rejects.toThrow();finish();await uncertain;
      const loaded=await store.load(value.logicalDeviceId);expect(loaded!.state).toBe('pending');expect(loaded!.receipt).toEqual(value.receipt);expect(loaded!.unoCompletion).toEqual(value.unoCompletion);expect(api.commit).toHaveBeenCalledOnce();
    }finally{vi.useRealTimers();}
  });
  it('failed native pending restoration quarantines reads rather than exposing active',async()=>{
    const value=unoFixture(),store=new CapacitorBleControllerCredentialStore(()=>accountA);await store.save(value);
    const native=await import('@aparajita/capacitor-secure-storage');let retired=false;
    vi.mocked(native.SecureStorage.setItem).mockImplementationOnce(async(k,v)=>{secureValues.set(k,v as string);retired=true;}).mockRejectedValueOnce(Error('unconfirmed-restore'));
    await expect(store.activateUno(value,()=>{if(retired)throw Error('retired');})).rejects.toThrow('UNO_STORAGE_OWNER_REQUIRED');
    await expect(store.load(value.logicalDeviceId)).rejects.toThrow('UNO_STORAGE_OWNER_REQUIRED');
  });
  const accountA = { authority: 'https://gateway.test', accountId: 'account-a' };
  const accountB = { authority: 'https://gateway.test', accountId: 'account-b' };

  beforeEach(() => secureValues.clear());
  it('roundtrips exact UNO completion with original commit/receipt and rejects cross-root storage',async()=>{
    const b=(n:number,v=1)=>new Uint8Array(n).fill(v),enc=(n:number,v=1)=>base64UrlEncode(b(n,v));
    const completion:UnoCompletion={type:'uno-wifi-admin-device-proof-v1',deviceProofVerified:true,deviceInstanceId:enc(16),setupSessionId:enc(16,2),setupSessionLocator:enc(8,3),noiseTranscriptHash:enc(32,4),controllerId:enc(16,5),accessEpoch:7,credentialVersion:1,permissions:15,clientNonce:enc(16,6),deviceNonce:enc(16,7),purpose:1,deviceProof:enc(32,8)};
    const value:BleControllerCredential={source:'enrollment',state:'pending',logicalDeviceId:'ble_'+enc(16),deviceInstanceId:b(16),accessEpoch:7,controllerId:b(16,5),controllerSecret:b(32,9),credentialVersion:1,permissions:15,intentId:b(16,10),commitId:b(16,11),receipt:b(32,12),unoCompletion:completion};
    const store=new CapacitorBleControllerCredentialStore(()=>accountA);await store.save(value);
    const loaded=await new CapacitorBleControllerCredentialStore(()=>accountA).load(value.logicalDeviceId);
    expect(loaded!.unoCompletion).toEqual(completion);expect(Object.isFrozen(loaded!.unoCompletion)).toBe(true);expect(loaded!.commitId).toEqual(value.commitId);expect(loaded!.receipt).toEqual(value.receipt);expect(loaded!.state).toBe('pending');
    await expect(store.save({...value,accessEpoch:8})).rejects.toThrow('UNO_COMPLETION_ROOT_MISMATCH');
    expect(await new CapacitorBleControllerCredentialStore(()=>accountB).load(value.logicalDeviceId)).toBeUndefined();
  });

  const wifiPending = (logicalDeviceId = 'device_11111111-1111-4111-8111-111111111111'): BleControllerCredential => ({
    source: 'wifiprov', state: 'pending', logicalDeviceId,
    deviceInstanceId: new Uint8Array(16).fill(1), accessEpoch: 1,
    controllerId: new Uint8Array(16).fill(2), controllerSecret: new Uint8Array(32).fill(3),
    credentialVersion: 1, permissions: 15,
    cloudContext: { credentialVersion: 2, locator: 'AQEBAQEBAQEBAQEBAQEBAQ' },
    intentId: new Uint8Array(), commitId: new Uint8Array(), receipt: new Uint8Array(),
  });

  it('persists WiFiProv pending before installation, without mixing it into BLE enrollment recovery', async () => {
    const first = new CapacitorBleControllerCredentialStore(() => accountA), value = wifiPending();
    await first.save(value);
    const reopened = new CapacitorBleControllerCredentialStore(() => accountA);
    expect((await reopened.findWiFiProv(value.deviceInstanceId))?.cloudContext).toEqual(value.cloudContext);
    await expect(reopened.findPending(value.deviceInstanceId)).resolves.toBeUndefined();
    await expect(reopened.listPending()).resolves.toEqual([]);
    await expect(new CapacitorBleControllerCredentialStore(() => accountB).findWiFiProv(value.deviceInstanceId))
      .resolves.toBeUndefined();
    await reopened.save({ ...value, state: 'active' });
    expect((await reopened.findWiFiProv(value.deviceInstanceId))?.state).toBe('active');
  });

  it('rejects malformed WiFiProv checkpoints and ambiguous identities', async () => {
    const store = new CapacitorBleControllerCredentialStore(() => accountA), value = wifiPending();
    await expect(store.save({ ...value, cloudContext: undefined })).rejects.toThrow();
    await expect(store.save({ ...value, cloudContext: { credentialVersion: 0, locator: value.cloudContext!.locator } })).rejects.toThrow();
    await expect(store.save({ ...value, cloudContext: { credentialVersion: 1, locator: 'not-a-locator' } })).rejects.toThrow();
    await store.save(value);
    await store.save(wifiPending('device_22222222-2222-4222-8222-222222222222'));
    await expect(store.findWiFiProv(value.deviceInstanceId)).rejects.toThrow('AMBIGUOUS');
    await expect(store.load(value.logicalDeviceId)).resolves.toBeDefined();
  });

  const prepared = (): BleControllerCredential => ({ ...wifiPending(), accessEpoch: 2,
    keyRotation: { phase: 'prepared', operationId: base64UrlEncode(new Uint8Array(16).fill(6)),
      previousContext: { ...wifiPending().cloudContext! },
      expectedAdmin: { accessEpoch: 1, controllerId: base64UrlEncode(new Uint8Array(16).fill(7)) } } });

  it('round-trips schema 6 preparation across storage recreation and keeps it out of BLE claim recovery', async () => {
    const value = prepared();
    await new CapacitorBleControllerCredentialStore(() => accountA).save(value);
    const encoded = [...secureValues.values()][0], raw = JSON.parse(encoded);
    expect(raw.version).toBe(6); expect(raw).not.toHaveProperty('deviceKey');
    const reopened = new CapacitorBleControllerCredentialStore(() => accountA);
    expect((await reopened.findWiFiProv(value.deviceInstanceId, true))?.keyRotation).toEqual(value.keyRotation);
    await expect(reopened.listPending()).resolves.toEqual([]);
    await expect(new CapacitorBleControllerCredentialStore(() => accountB).load(value.logicalDeviceId)).resolves.toBeUndefined();
    const ready = { ...value, keyRotation: { ...value.keyRotation!, phase: 'key-ready' as const },
      cloudContext: { credentialVersion: 3, locator: base64UrlEncode(new Uint8Array(16).fill(8)) } };
    await reopened.save(ready);
    expect((await reopened.load(value.logicalDeviceId))?.cloudContext).toEqual(ready.cloudContext);
    await reopened.save({ ...ready, state: 'active', keyRotation: undefined });
    expect(JSON.parse([...secureValues.values()][0]).version).toBe(5);
    expect((await reopened.load(value.logicalDeviceId))?.keyRotation).toBeUndefined();
  });

  it('does not reinterpret replacement checkpoints as legacy first-install records', async () => {
    const store = new CapacitorBleControllerCredentialStore(() => accountA), value = prepared();
    await store.save(value);
    const [key, encoded] = [...secureValues.entries()][0];
    secureValues.set(key, JSON.stringify({ ...JSON.parse(encoded), version: 5 }));
    await expect(store.load(value.logicalDeviceId)).rejects.toThrow('CORRUPT');
    secureValues.set(key, JSON.stringify({ ...JSON.parse(encoded), keyRotation: undefined }));
    await expect(store.load(value.logicalDeviceId)).rejects.toThrow('CORRUPT');
  });

  it('serializes only the non-secret journal fields, not an accidentally spread reveal response', async () => {
    const value = prepared(), extra = { deviceKey: 'must-not-persist', controllerSecret: 'must-not-persist' };
    await new CapacitorBleControllerCredentialStore(() => accountA).save({ ...value,
      cloudContext: { ...value.cloudContext, ...extra }, keyRotation: { ...value.keyRotation, ...extra,
        previousContext: { ...value.keyRotation!.previousContext, ...extra } } } as any);
    const encoded = [...secureValues.values()][0];
    expect(encoded).not.toContain('must-not-persist');
    expect(JSON.parse(encoded).keyRotation).toEqual(value.keyRotation);
  });

  it('rejects malformed phase/operation/generation, active journals and inherited Presence', async () => {
    const store = new CapacitorBleControllerCredentialStore(() => accountA), value = prepared();
    for (const patch of [{ phase: 'other' }, { operationId: 'bad' },
      { expectedAdmin: { accessEpoch: 0xffffffff, controllerId: value.keyRotation!.expectedAdmin!.controllerId } },
      { expectedAdmin: { accessEpoch: 1, controllerId: base64UrlEncode(value.controllerId) } },
      { previousContext: { credentialVersion: 3, locator: value.cloudContext!.locator } }, { phase: 'key-ready' }]) {
      await expect(store.save({ ...value, keyRotation: { ...value.keyRotation, ...patch } } as any)).rejects.toThrow();
    }
    await expect(store.save({ ...value, state: 'active' })).rejects.toThrow();
    await expect(store.save({ ...value, presenceKeys: [{ state: 'current', version: 1, accessEpoch: 2,
      key: new Uint8Array(16).fill(4) }] })).rejects.toThrow();
    expect(secureValues.size).toBe(0);
  });

  it('persists enrollment PresenceKey with the pending recovery evidence', async () => {
    const logicalDeviceId = 'ble_AAECAwQFBgcICQoLDA0ODw';
    const credential: BleControllerCredential = {
      source: 'enrollment',
      state: 'pending',
      logicalDeviceId,
      deviceInstanceId: new Uint8Array(16).fill(1),
      accessEpoch: 2,
      controllerId: new Uint8Array(16).fill(3),
      controllerSecret: new Uint8Array(32).fill(4),
      credentialVersion: 1,
      permissions: 0x0f,
      presenceKeys: [{
        state: 'current',
        accessEpoch: 2,
        version: 5,
        key: new Uint8Array(16).fill(6),
      }],
      intentId: new Uint8Array(16).fill(7),
      commitId: new Uint8Array(16).fill(8),
      receipt: new Uint8Array(16).fill(9),
    };
    const store = new CapacitorBleControllerCredentialStore(() => accountA);

    await store.save(credential);
    const loaded = await store.load(logicalDeviceId);

    await expect(store.listPending()).resolves.toEqual([logicalDeviceId]);
    expect(loaded?.presenceKeys?.[0]?.version).toBe(5);
    expect(loaded?.presenceKeys?.[0]?.key).toEqual(new Uint8Array(16).fill(6));
    loaded?.controllerSecret.fill(0);
    loaded?.presenceKeys?.[0]?.key.fill(0);
  });

  it('atomically replaces the bounded current and previous PresenceKeys', async () => {
    const logicalDeviceId = 'ble_AAECAwQFBgcICQoLDA0ODw';
    const store = new CapacitorBleControllerCredentialStore(() => accountA);
    await store.save({
      source: 'wifiprov',
      state: 'active',
      logicalDeviceId,
      deviceInstanceId: new Uint8Array(16).fill(1),
      accessEpoch: 7,
      controllerId: new Uint8Array(16).fill(2),
      controllerSecret: new Uint8Array(32).fill(3),
      credentialVersion: 1,
      permissions: 0x0f,
      intentId: new Uint8Array(),
      commitId: new Uint8Array(),
      receipt: new Uint8Array(),
    });

    await store.replacePresenceKeys(logicalDeviceId, [
      { state: 'current', accessEpoch: 7, version: 3, key: new Uint8Array(16).fill(4) },
      { state: 'previous', accessEpoch: 7, version: 2, key: new Uint8Array(16).fill(5) },
    ]);

    const loaded = await store.load(logicalDeviceId);
    await expect(store.listPending()).resolves.toEqual([]);
    expect(loaded?.presenceKeys?.map(value => [value.state, value.version]))
      .toEqual([['current', 3], ['previous', 2]]);
    loaded?.controllerSecret.fill(0);
    for (const value of loaded?.presenceKeys ?? []) value.key.fill(0);
  });

  it('does not expose one account credential to another account or authority', async () => {
    const logicalDeviceId = 'ble_AAECAwQFBgcICQoLDA0ODw';
    const storeA = new CapacitorBleControllerCredentialStore(() => accountA);
    await storeA.save({
      source: 'wifiprov',
      state: 'active',
      logicalDeviceId,
      deviceInstanceId: new Uint8Array(16).fill(1),
      accessEpoch: 7,
      controllerId: new Uint8Array(16).fill(2),
      controllerSecret: new Uint8Array(32).fill(3),
      credentialVersion: 1,
      permissions: 0x0f,
      intentId: new Uint8Array(),
      commitId: new Uint8Array(),
      receipt: new Uint8Array(),
    });

    await expect(new CapacitorBleControllerCredentialStore(() => accountB)
      .load(logicalDeviceId)).resolves.toBeUndefined();
    await expect(new CapacitorBleControllerCredentialStore(() => ({
      authority: 'https://other.test', accountId: accountA.accountId,
    })).load(logicalDeviceId)).resolves.toBeUndefined();
    await expect(storeA.load(logicalDeviceId)).resolves.toBeDefined();
  });
});
