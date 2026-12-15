import {afterEach, describe, expect, it, vi} from 'vitest';
import {webcrypto, createHmac} from 'node:crypto';
import {BleDirectClient} from './client';
import {BleDirectSession} from './session';
import {BleDirectCrypto, controllerAuthProof, directAuthTranscript, concatBytes} from './crypto';
import {BleApplicationMode} from './wire';
import {Bbp2MessageKind as Kind, Bbp2FrameFlag, decodeFrame, encodeFrame, encodeCanonicalMap as map,
  encodeCanonicalUnsigned as u, encodeCanonicalArray as a, encodeCanonicalByteString as b} from '../../protocol/device-v2';
import {MaintenanceRoot, exchangeNetworkMaintenance, maintenanceBegin, maintenanceEndpointSupported,
  maintenanceServiceName, NETWORK_MAINTENANCE_FEATURE} from './network-maintenance';

const bytes = (n: number, v: number) => new Uint8Array(n).fill(v), text = (s: string) => new TextEncoder().encode(s);
const crypto = () => new BleDirectCrypto(webcrypto as unknown as Crypto);
const root = (): MaintenanceRoot => ({deviceInstanceId: bytes(16, 0x11), controllerId: bytes(16, 0x22),
  controllerSecret: bytes(32, 0x43), accessEpoch: 1, credentialVersion: 1, permissions: 15});
const window = () => ({check() {}, remaining: () => 5000});
const hex = (v: Uint8Array) => Buffer.from(v).toString('hex');
export function deviceEndpoint(r: MaintenanceRoot, state = 1, changed?: (response: Uint8Array) => void) {
  let q!: Uint8Array; let digest = bytes(32, 0x66); const server = bytes(16, 0x55), calls: Uint8Array[] = [];
  const mac = (domain: string) => new Uint8Array(createHmac('sha256', r.controllerSecret).update(domain)
    .update(r.deviceInstanceId).update(q).update(server).update(digest).digest());
  const exchange = async (body: Uint8Array) => {
    calls.push(body.slice());
    if (body[1] === 1) { q = body.slice(); return concatBytes(Uint8Array.of(1, 0x81), server, digest, mac('blinker.provision-mode.challenge.v1')); }
    if (body[1] === 2) {
      expect(body.subarray(18)).toEqual(mac(q[2] === 1 ? 'blinker.provision-mode.mutate.v1' : 'blinker.provision-mode.query.v1'));
      const out = new Uint8Array(117); out.set([1, 0x82, state, q[3], state === 5 ? 22 : 0]);
      out.set(q.subarray(28, 44), 5); out.set(digest, 21); out.set(digest, 53);
      const binding = mac('blinker.provision-mode.response.v1');
      out.set(createHmac('sha256', binding).update(out.subarray(0, 85)).digest(), 85); changed?.(out); return out;
    }
    throw Error('unexpected Collect');
  };
  return {exchange, calls};
}
afterEach(() => {vi.restoreAllMocks(); vi.useRealTimers();});
describe('SDK v1 fixed network-maintenance codec', () => {
  it('matches literal Begin and independent Node HMAC transcript golden (nonsecret)', async () => {
    const c = crypto(); vi.spyOn(c, 'random').mockImplementation(n => bytes(n, 0x44));
    const endpoint = deviceEndpoint(root());
    const q = maintenanceBegin(root(), 1, 'softap', bytes(16, 0x33), bytes(16, 0x44));
    expect(hex(q)).toBe('010101010000000100000001222222222222222222222222222222223333333333333333333333333333333344444444444444444444444444444444');
    const result = await exchangeNetworkMaintenance(root(), 1, 'softap', bytes(16, 0x33), endpoint.exchange, window(), undefined, c);
    expect(result.state).toBe('accepted'); expect(endpoint.calls.map(x => x[1])).toEqual([1, 2]);
    expect(hex(endpoint.calls[1].subarray(18))).toBe('b24bebf5a07b4362a8e7e07237ba7222222f34ad1ba1b05a701abb1a1d21886b');
    expect(maintenanceServiceName(root().deviceInstanceId)).toBe('BLINKER_111111111111');
  });
  it.each([1,2,3,4,5])('authenticates every finite state %s', async state => {
    const endpoint = deviceEndpoint(root(), state);
    expect((await exchangeNetworkMaintenance(root(), 2, 'ble', bytes(16, 3), endpoint.exchange, window(), undefined, crypto())).state)
      .toBe(['accepted','pending','ready','unknown','rejected'][state - 1]);
  });
  it.each([2,3,4,5,21,53,85,116])('refuses altered authenticated result byte %s', async offset => {
    const endpoint = deviceEndpoint(root(), 3, out => { out[offset] ^= 1; });
    await expect(exchangeNetworkMaintenance(root(), 2, 'ble', bytes(16,3), endpoint.exchange, window(), undefined, crypto())).rejects.toThrow();
  });
  it('never replays Begin or Proof while collecting the original mailbox', async () => {
    const endpoint = deviceEndpoint(root()); let pending: Uint8Array | undefined; const dispatched: number[] = [];
    const exchange = async (body: Uint8Array) => {
      dispatched.push(body[1]);
      if (body[1] !== 3) { pending = await endpoint.exchange(body); return Uint8Array.of(1,0x80); }
      return pending!;
    };
    await exchangeNetworkMaintenance(root(), 1, 'ble', bytes(16,3), exchange, window(), undefined, crypto());
    expect(dispatched).toEqual([1,3,2,3]);
  });
  it('rejects wrong origin, old plugin, duplicate entry and read-only-only SoftAP', async () => {
    await expect(exchangeNetworkMaintenance(root(), 2, 'ble', bytes(16,3), deviceEndpoint(root()).exchange,
      window(), bytes(32,7), crypto())).rejects.toThrow();
    expect(maintenanceEndpointSupported({customEndpoints:true}, 'ble')).toBe(false);
    const entry = {endpoint:'blinker-maint-v1',ble:true,softApSdkManaged:false,softApSystemConnected:true,initialCloudCandidate:true};
    expect(maintenanceEndpointSupported({customEndpoints:true,customEndpointCapabilities:[entry]}, 'softap')).toBe(false);
    expect(maintenanceEndpointSupported({customEndpoints:true,customEndpointCapabilities:[entry,entry]}, 'ble')).toBe(false);
  });
  it('does not publish after the original window expires during crypto', async () => {
    const c = crypto(), actual = c.hmac.bind(c); let expired = false;
    vi.spyOn(c,'hmac').mockImplementation(async (...args) => { const v = await actual(...args); expired = true; return v; });
    const endpoint = deviceEndpoint(root());
    await expect(exchangeNetworkMaintenance(root(),1,'ble',bytes(16,3),endpoint.exchange,
      {check(){if(expired)throw Error('expired');},remaining:()=>5000},undefined,c)).rejects.toThrow('expired');
    expect(endpoint.calls.map(x=>x[1])).toEqual([1]);
  });
});

async function actualClient(maintenance: boolean, typed = false) {
  const c = crypto(), secret = bytes(32,6), credential = {...root(),controllerSecret:secret.slice(),source:'wifiprov' as const,
    state:'active' as const,logicalDeviceId:'device_11111111-1111-4111-8111-111111111111',intentId:bytes(0,0),commitId:bytes(0,0),receipt:bytes(0,0)};
  vi.spyOn(c,'random').mockImplementation(n=>bytes(n,1));
  vi.spyOn(BleDirectSession.prototype,'synchronize').mockResolvedValue(undefined);
  const ctx={controllerId:credential.controllerId,domain:2,accessEpoch:1,credentialVersion:1,permissions:15,clientNonce:bytes(16,1),deviceNonce:bytes(16,10)};
  const proof=await controllerAuthProof(c,secret,ctx,'device');
  const material=await c.hkdf(await c.sha256(text('BLINKER-DIRECT-AUTH/1'),directAuthTranscript(ctx)),secret,text('BLINKER-DIRECT-SESSION/1'),96);
  const binding=material.slice(80), records:Uint8Array[]=[], waiters:{resolve(v:Uint8Array):void;reject(e:Error):void}[]=[];
  let received=0, connected=false; const hellos:number[]=[];
  const push=(v:Uint8Array)=>{const w=waiters.shift();if(w)w.resolve(v);else records.push(v);};
  const frame=(kind:Kind,seq:number,body:Uint8Array)=>encodeFrame({kind,sequence:seq,body,flags:Bbp2FrameFlag.IsResponse});
  const hello=(features=0)=>map([[0,u(0)],[1,a([u(2)])],[2,u(0x22e3|features)],[3,u(512)],[4,u(512)],[8,a([u(2)])],[9,u(4)]]);
  const nonce=(prefix:Uint8Array,seq:number)=>{const out=new Uint8Array(12);out.set(prefix);new DataView(out.buffer).setUint32(8,seq);return out;};
  const link={connect:vi.fn(async()=>{connected=true;}),waitForMode:vi.fn(),
    captureGeneration:()=>()=>{if(!connected)throw Error('retired');},
    captureRetirementOwner:()=>({assertOwned:()=>{if(!connected)throw Error('retired');},close:()=>link.disconnect()}),
    disconnect:vi.fn(async()=>{connected=false;for(const w of waiters.splice(0))w.reject(Error('closed'));}),
    receiveRecord:()=>records.length?Promise.resolve(records.shift()!):new Promise<Uint8Array>((resolve,reject)=>waiters.push({resolve,reject})),
    sendRecord:vi.fn(async(record:Uint8Array)=>{
      received++;
      if(received<=3){const f=decodeFrame(record);
        if(received===1)push(frame(Kind.Hello,f.sequence,hello()));
        if(received===2)push(frame(Kind.AuthResult,f.sequence,map([[0,u(2)],[1,u(0)],[2,b(concatBytes(Uint8Array.of(0x81),ctx.deviceNonce,Uint8Array.of(0,0,0,15),proof))]])));
        if(received===3)push(frame(Kind.AuthResult,f.sequence,map([[0,u(2)],[1,u(1)]])));return;
      }
      const h=record.slice(0,8),seq=new DataView(record.buffer,record.byteOffset).getUint32(4);
      const raw=await c.aesGcmDecrypt(material.slice(0,32),nonce(material.slice(64,72),seq),
        concatBytes(text('BLINKER-DIRECT-RECORD/1'),Uint8Array.of(1),binding,h),record.slice(8));
      const f=decodeFrame(raw);expect(f.kind).toBe(Kind.Hello);
      const {CborReader}=await import('../../protocol/device-v2'); const reader=new CborReader(f.body);let features=0;
      reader.readMapSize(10);expect(reader.readUnsigned()).toBe(0);reader.readUnsigned();
      expect(reader.readUnsigned()).toBe(1);const versions=reader.readArraySize(4);for(let i=0;i<versions;i++)reader.readUnsigned();
      expect(reader.readUnsigned()).toBe(2);features=reader.readUnsigned();
      hellos.push(features);
      const response=frame(Kind.Hello,f.sequence,hello(features&NETWORK_MAINTENANCE_FEATURE));
      const head=new Uint8Array(8);head.set([0xd3,0x10]);new DataView(head.buffer).setUint16(2,response.length);
      push(concatBytes(head,await c.aesGcmEncrypt(material.slice(32,64),nonce(material.slice(72,80),0),
        concatBytes(text('BLINKER-DIRECT-RECORD/1'),Uint8Array.of(2),binding,head),response)));
    })};
  const store={load:async()=>structuredClone(credential),captureScope:vi.fn(()=>()=>{}),subscribeChanges:()=>()=>{}};
  const client=new BleDirectClient(link,{} as never,store as never,c,undefined,typed,()=>{},maintenance);
  const session=await client.connect(credential.logicalDeviceId,{profile:{mode:BleApplicationMode.Direct}} as never);
  return {session,client,store,hellos,crypto:c,link};
}
describe('real Method2/AES/Hello independent maintenance switch',()=>{
  it('negotiates maintenance with typed tasks OFF (regression)',async()=>{
    const f=await actualClient(true,false);try{
      expect(f.store.captureScope).toHaveBeenCalledOnce();expect(f.hellos).toHaveLength(1);
      expect(f.hellos[0]&NETWORK_MAINTENANCE_FEATURE).not.toBe(0);expect(f.session.networkMaintenanceSupported).toBe(true);
      expect(f.client.captureAdminTaskPrivateLease(f.session)).toBeUndefined();
    }finally{await f.session.close();}
  });
  it('preserves default-off legacy Hello and does not create a task holder',async()=>{
    const f=await actualClient(false,false);try{expect(f.hellos).toEqual([]);expect(f.session.networkMaintenanceSupported).toBe(false);
      expect(f.store.captureScope).not.toHaveBeenCalled();}finally{await f.session.close();}
  });
  it('rechecks the real maintenance sender after AES and closes on a late invalidation before native dispatch',async()=>{
    const f=await actualClient(true,false);const before=f.link.sendRecord.mock.calls.length;
    const encrypt=f.crypto.aesGcmEncrypt.bind(f.crypto);let live=true;
    vi.spyOn(f.crypto,'aesGcmEncrypt').mockImplementation(async(...args)=>{const result=await encrypt(...args);live=false;return result;});
    await expect(f.session.networkMaintenance(Uint8Array.of(1,3,...bytes(16,1)),
      {check(){if(!live)throw Error('root changed during encryption');},remaining:()=>1000})).rejects.toThrow();
    expect(f.link.sendRecord).toHaveBeenCalledTimes(before);expect(f.session.state).toBe('closed');await f.session.close();
  });
  it('has only one physical dispatch when an AckRequired maintenance response is lost',async()=>{
    let waitingReject!:(e:Error)=>void;const send=vi.fn(async()=>{});
    const channel={logicalDeviceId:'fixture',createFrame:(kind:Kind,flags:number,body:Uint8Array)=>({kind,flags,body,sequence:1}),
      send,sendNetworkMaintenance:send,receive:()=>new Promise<never>((_,reject)=>{waitingReject=reject;}),
      close:async()=>{waitingReject?.(Error('closed'));}};
    const session=new BleDirectSession(channel,undefined,15,undefined,undefined,true);
    await expect(session.networkMaintenance(Uint8Array.of(1,3,...bytes(16,1)),window())).rejects.toThrow('timed out');
    expect(send).toHaveBeenCalledOnce();await session.close();
  });
});
