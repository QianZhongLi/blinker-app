import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {webcrypto} from 'node:crypto';
import {BleDirectCrypto,DirectSecureInitiator} from './crypto';
import {createAdminTaskPrivateHolder} from './admin-task-private-holder';
import {BleDirectSecureChannel} from './secure-channel';
import {BleApplicationMode} from './wire';
import {decodeFrame,encodeCanonicalArray as a,encodeCanonicalUnsigned as u,encodeCanonicalByteString as b} from '../../protocol/device-v2/codec';
import {inspectAdminTaskIntent} from './admin-task-typed-grant';

const native=vi.hoisted(()=>({initialize:vi.fn(async()=>undefined),connect:vi.fn(async(_id:string,_cb:()=>void)=>undefined),
  getServices:vi.fn(async()=>[{uuid:'5f6d0001-3f5b-4e4f-9f4d-626c696e6b32',characteristics:[
    {uuid:'5f6d0002-3f5b-4e4f-9f4d-626c696e6b32',properties:{write:true}},
    {uuid:'5f6d0003-3f5b-4e4f-9f4d-626c696e6b32',properties:{notify:true}}]}]),
  startNotifications:vi.fn(async()=>undefined),stopNotifications:vi.fn(async()=>undefined),
  disconnect:vi.fn(async()=>undefined),write:vi.fn(async()=>undefined)}));
vi.mock('@capacitor-community/bluetooth-le',()=>({BleClient:native,ScanMode:{SCAN_MODE_LOW_LATENCY:2}}));
vi.mock('@capacitor/core',()=>({Capacitor:{getPlatform:()=> 'web'}}));
vi.mock('../../bluetooth/scan',()=>({bleScanner:{run:vi.fn()}}));
const bytes=(n:number,v=1)=>new Uint8Array(n).fill(v);
const target={device:{deviceId:'retire-fixture'},profile:{mode:BleApplicationMode.Direct,wireVersion:3,capabilities:0x51,modeLocator:bytes(8)}};
const turn=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
const deferred=()=>{let resolve!:()=>void,reject!:(e:Error)=>void;const promise=new Promise<void>((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
// Each test imports a fresh module lifetime. There is deliberately no production
// reset export: a native-release UNKNOWN remains quarantined in its own runtime.
beforeEach(()=>{vi.resetModules();vi.clearAllMocks();});
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});
async function fixture(){
  const {CapacitorBleDirectRecordLink}=await import('./transport');
  let active=true;
  const link=new CapacitorBleDirectRecordLink({signal:new AbortController().signal,assertAcquire(){},assertActive(){if(!active)throw Error('ACCOUNT');}});
  await link.connect(target);const owner=link.captureRetirementOwner();
  const crypto=new BleDirectCrypto(webcrypto as unknown as Crypto);
  const secure=await DirectSecureInitiator.create(crypto,bytes(32),{controllerId:bytes(16),domain:2,accessEpoch:1,
    credentialVersion:1,permissions:15,clientNonce:bytes(16,2),deviceNonce:bytes(16,3)});
  const binding=secure.copyRegistrationBinding();
  let channel!:BleDirectSecureChannel;
  const holder=createAdminTaskPrivateHolder({secret:bytes(32),binding,deviceInstanceId:bytes(16),crypto,
    checkCurrent(){if(!active)throw Error('ACCOUNT');},readBinding:()=>secure.copyRegistrationBinding(),
    retire:()=>channel.close(),subscribeCredentialChange:()=>()=>undefined});
  channel=new BleDirectSecureChannel('synthetic',{
    connect:t=>link.connect(t),waitForMode:(...v)=>link.waitForMode(...v),sendRecord:(...v)=>link.sendRecord(...v),
    receiveRecord:t=>link.receiveRecord(t),disconnect:()=>owner.close(),
  },secure,256,1,holder.port);
  const authority={deviceInstanceId:bytes(16),taskScope:bytes(16,2),rootDigest:bytes(32,3)};
  const intent={operation:2 as const,prepare:a([u(1),b(bytes(16,4)),u(0),u(0xffffffff)]),authority};
  const digest=await crypto.sha256(inspectAdminTaskIntent(intent).digestTranscript);
  const challenge=a([u(1),b(authority.deviceInstanceId),b(authority.taskScope),b(authority.rootDigest),b(bytes(16,5)),b(bytes(16,4)),b(digest)]);
  // Real holder, secure-channel permit sequence and native record fragment path;
  // the controlled crypto port provides the synthetic peer Challenge, no RF.
  vi.spyOn(secure,'encrypt').mockImplementation(async encoded=>{
    const frame=decodeFrame(encoded);
    holder.port.observeResult(a([u(1),u(4),b(challenge)]),frame.sequence);
    return encoded;
  });
  return{link,owner,holder,channel,intent,setAccountOff:()=>{active=false;},CapacitorBleDirectRecordLink};
}
describe('owned retirement actual lifecycle ports',()=>{
  it('account expiry does not remove cleanup ownership; close is acknowledged exactly once',async()=>{
    const f=await fixture(),lease=f.holder.capture();f.setAccountOff();
    const deadline={wall:Date.now()+1000,monotonic:performance.now()+1000};
    const first=lease.retireConnection(deadline);expect(lease.retireConnection(deadline)).toBe(first);
    await first;expect(native.disconnect).toHaveBeenCalledOnce();expect(native.stopNotifications).toHaveBeenCalledOnce();
    expect(()=>lease.assertCurrent()).toThrow();
  });
  it('a successful Prepare followed by HTTP loss can retire the occupied native session',async()=>{
    const f=await fixture(),lease=f.holder.capture(),deadline={wall:Date.now()+1000,monotonic:performance.now()+1000};
    await lease.prepare(f.intent,new AbortController().signal,deadline);
    expect(()=>f.holder.capture()).toThrow();
    await lease.retireConnection();expect(native.disconnect).toHaveBeenCalledOnce();
    expect(()=>f.holder.capture()).toThrow();
  });
  it('older capture cannot close or retire its replacement',async()=>{
    const f=await fixture(),old=f.holder.capture(),current=f.holder.capture();
    await expect(old.retireConnection()).rejects.toThrow('RETIRED');expect(native.disconnect).not.toHaveBeenCalled();
    current.assertCurrent();await current.retireConnection({wall:Date.now()+1000,monotonic:performance.now()+1000});
  });
  it('pending stop notifications is bounded UNKNOWN, never a released receipt; late ack does not revive it',async()=>{
    const f=await fixture(),lease=f.holder.capture(),stop=deferred();
    native.stopNotifications.mockImplementationOnce(()=>stop.promise);
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date','performance']});
    const p=lease.retireConnection({wall:Date.now()+20,monotonic:performance.now()+20});
    const rejection=expect(p).rejects.toThrow('ADMIN_TASK_RETIREMENT_UNKNOWN');
    await vi.advanceTimersByTimeAsync(20);await rejection;
    const next=new f.CapacitorBleDirectRecordLink();await expect(next.connect(target)).rejects.toThrow('ACQUISITION_BUSY');
    stop.resolve();await turn();await expect(p).rejects.toThrow('UNKNOWN');
    expect(lease.retireConnection()).toBe(p);expect(native.disconnect).toHaveBeenCalledOnce();
    await next.connect(target);await next.disconnect();
  });
  it('already expired cleanup still dispatches once, but cannot publish success',async()=>{
    const f=await fixture(),lease=f.holder.capture();
    await expect(lease.retireConnection({wall:Date.now()-1,monotonic:performance.now()-1})).rejects.toThrow('UNKNOWN');
    await turn();expect(native.disconnect).toHaveBeenCalledOnce();
  });
  it('actual native disconnect rejection is sticky across links, not reset for another account',async()=>{
    const f=await fixture(),lease=f.holder.capture();native.disconnect.mockRejectedValueOnce(Error('private native detail'));
    await expect(lease.retireConnection({wall:Date.now()+1000,monotonic:performance.now()+1000})).rejects.toThrow('UNKNOWN');
    await expect(new f.CapacitorBleDirectRecordLink().connect(target)).rejects.toThrow('NATIVE_RELEASE_FAILED');
    await expect(f.owner.close()).rejects.toThrow('NATIVE_RELEASE_FAILED');expect(native.disconnect).toHaveBeenCalledOnce();
  });
  it('synchronous native throw is observed through the same close promise',async()=>{
    const f=await fixture(),lease=f.holder.capture();native.disconnect.mockImplementationOnce(()=>{throw Error('private');});
    await expect(lease.retireConnection({wall:Date.now()+1000,monotonic:performance.now()+1000})).rejects.toThrow('UNKNOWN');
    await expect(lease.retireConnection()).rejects.toThrow('UNKNOWN');expect(native.disconnect).toHaveBeenCalledOnce();
  });
  it('late native connect must settle before cleanup; a second link cannot acquire that physical id',async()=>{
    const {CapacitorBleDirectRecordLink}=await import('./transport'),late=deferred();native.connect.mockImplementationOnce(()=>late.promise);
    const abort=new AbortController(),link=new CapacitorBleDirectRecordLink({signal:abort.signal,assertAcquire(){},assertActive(){}});
    const connecting=link.connect(target).catch(e=>e);await turn();const owner=link.captureRetirementOwner();
    abort.abort();const closing=owner.close();await turn();expect(native.disconnect).toHaveBeenCalledOnce();
    const next=new CapacitorBleDirectRecordLink();await expect(next.connect(target)).rejects.toThrow('ACQUISITION_BUSY');
    late.resolve();await connecting;await closing;expect(native.disconnect).toHaveBeenCalledTimes(2);
    await next.connect(target);const count=native.disconnect.mock.calls.length;
    await owner.close();expect(()=>owner.assertOwned()).toThrow('OWNER');expect(native.disconnect).toHaveBeenCalledTimes(count);
    await next.disconnect();
  });
  it('old native callbacks cannot retire a new same-id acquisition',async()=>{
    const f=await fixture(),old=native.connect.mock.calls[0][1];await f.owner.close();
    const next=new f.CapacitorBleDirectRecordLink();await next.connect(target);old();
    next.captureGeneration()();await next.disconnect();
  });
  it('pending native disconnect expires without granting a successor acquisition',async()=>{
    const f=await fixture(),lease=f.holder.capture(),pending=deferred();native.disconnect.mockImplementationOnce(()=>pending.promise);
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date','performance']});
    const p=lease.retireConnection({wall:Date.now()+15,monotonic:performance.now()+15});
    const rejected=expect(p).rejects.toThrow('UNKNOWN');await vi.advanceTimersByTimeAsync(15);await rejected;
    await expect(new f.CapacitorBleDirectRecordLink().connect(target)).rejects.toThrow('ACQUISITION_BUSY');
    pending.resolve();await turn();await expect(p).rejects.toThrow('UNKNOWN');
    expect(native.disconnect).toHaveBeenCalledOnce();
  });
  it('caller cannot extend the Prepare publication deadline; late ack remains UNKNOWN',async()=>{
    const f=await fixture(),lease=f.holder.capture();
    await lease.prepare(f.intent,new AbortController().signal,{wall:Date.now()+1000,monotonic:performance.now()+1000});
    const pending=deferred();native.disconnect.mockImplementationOnce(()=>pending.promise);
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date','performance']});
    const p=lease.retireConnection({wall:Date.now()+10000,monotonic:performance.now()+10000});
    const rejected=expect(p).rejects.toThrow('UNKNOWN');await vi.advanceTimersByTimeAsync(1001);await rejected;
    pending.resolve();await turn();await expect(p).rejects.toThrow('UNKNOWN');
  });
  it('expired successful Prepare still dispatches cleanup without first invoking live()',async()=>{
    const f=await fixture(),lease=f.holder.capture();
    await lease.prepare(f.intent,new AbortController().signal,{wall:Date.now()+1000,monotonic:performance.now()+1000});
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date','performance']});await vi.advanceTimersByTimeAsync(1001);
    await expect(lease.retireConnection()).rejects.toThrow('UNKNOWN');await turn();expect(native.disconnect).toHaveBeenCalledOnce();
  });
  it('late notification registration is drained before releasing the acquisition',async()=>{
    const {CapacitorBleDirectRecordLink}=await import('./transport'),late=deferred();native.startNotifications.mockImplementationOnce(()=>late.promise);
    const link=new CapacitorBleDirectRecordLink(),connecting=link.connect(target).catch(e=>e);await turn();
    const owner=link.captureRetirementOwner(),closing=owner.close();await turn();expect(native.disconnect).toHaveBeenCalledOnce();
    await expect(new CapacitorBleDirectRecordLink().connect(target)).rejects.toThrow('ACQUISITION_BUSY');
    late.resolve();await connecting;await closing;expect(native.stopNotifications).toHaveBeenCalledTimes(2);
    expect(native.disconnect).toHaveBeenCalledTimes(2);
  });
  it('same physical-id case aliases cannot overlap; a different peer can still acquire',async()=>{
    const f=await fixture(),next=new f.CapacitorBleDirectRecordLink();
    await expect(next.connect({...target,device:{deviceId:target.device.deviceId.toUpperCase()}})).rejects.toThrow('ACQUISITION_BUSY');
    const other=new f.CapacitorBleDirectRecordLink();await other.connect({...target,device:{deviceId:'another-peer'}});
    await other.disconnect();await f.owner.close();
  });
  it('synchronous retirement dispatch failure is observed without an unhandled rejection',async()=>{
    const crypto=new BleDirectCrypto(webcrypto as unknown as Crypto),retire=vi.fn(()=>{throw Error('private');});
    const holder=createAdminTaskPrivateHolder({secret:bytes(32),binding:bytes(16),deviceInstanceId:bytes(16),crypto,
      readBinding:()=>bytes(16),checkCurrent(){},retire,subscribeCredentialChange:()=>()=>undefined});
    holder.port.bindSender(async()=>undefined);const lease=holder.capture();
    await expect(lease.retireConnection({wall:Date.now()+1000,monotonic:performance.now()+1000})).rejects.toThrow('UNKNOWN');
    await expect(lease.retireConnection()).rejects.toThrow('UNKNOWN');expect(retire).toHaveBeenCalledOnce();
  });
  it('ACK at the exact monotonic boundary is UNKNOWN even with a frozen wall clock',async()=>{
    const f=await fixture(),lease=f.holder.capture(),pending=deferred();native.disconnect.mockImplementationOnce(()=>pending.promise);
    const wall=Date.now(),mono=performance.now();let elapsed=0;
    vi.spyOn(Date,'now').mockReturnValue(wall);vi.spyOn(performance,'now').mockImplementation(()=>mono+elapsed);
    const p=lease.retireConnection({wall:wall+1000,monotonic:mono+50});
    const rejected=expect(p).rejects.toThrow('UNKNOWN');await turn();elapsed=50;pending.resolve();await rejected;
    await expect(p).rejects.toThrow('UNKNOWN');expect(native.disconnect).toHaveBeenCalledOnce();
  });
  it('a caller deadline can only shorten the original publication window',async()=>{
    const f=await fixture(),lease=f.holder.capture();
    await lease.prepare(f.intent,new AbortController().signal,{wall:Date.now()+1000,monotonic:performance.now()+1000});
    const stop=deferred();native.stopNotifications.mockImplementationOnce(()=>stop.promise);
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date','performance']});
    const p=lease.retireConnection({wall:Date.now()+10,monotonic:performance.now()+10});
    const rejected=expect(p).rejects.toThrow('UNKNOWN');await vi.advanceTimersByTimeAsync(10);await rejected;
    stop.resolve();await turn();await expect(p).rejects.toThrow('UNKNOWN');
  });
  it('synchronous acquisition cancellation before native connect does not close by deviceId',async()=>{
    const {CapacitorBleDirectRecordLink}=await import('./transport'),abort=new AbortController();
    const link=new CapacitorBleDirectRecordLink({signal:abort.signal,assertAcquire(){},assertActive(){},onAcquire:()=>abort.abort()});
    await expect(link.connect(target)).rejects.toMatchObject({name:'AbortError'});
    expect(native.connect).not.toHaveBeenCalled();expect(native.stopNotifications).not.toHaveBeenCalled();expect(native.disconnect).not.toHaveBeenCalled();
    const next=new CapacitorBleDirectRecordLink();await next.connect(target);await next.disconnect();
  });
  it('same link rejects B while A native connect is pending without changing A generation or owner',async()=>{
    const {CapacitorBleDirectRecordLink}=await import('./transport'),late=deferred();
    native.connect.mockImplementationOnce(()=>late.promise);
    const link=new CapacitorBleDirectRecordLink(),a=link.connect(target).then(()=>undefined,e=>e);
    await turn();const owner=link.captureRetirementOwner();
    try {
      const b=await link.connect({...target,device:{deviceId:'peer-B'}}).then(()=>undefined,e=>e);
      expect(b).toBeInstanceOf(Error);expect(b.message).toBe('BLE_DIRECT_ACQUISITION_BUSY');
      expect(native.connect).toHaveBeenCalledOnce();owner.assertOwned();
      late.resolve();expect(await a).toBeUndefined();link.captureGeneration()();
      await owner.close();expect(native.disconnect).toHaveBeenCalledOnce();
    } finally {late.resolve();await a;await link.disconnect().catch(()=>undefined);}
  });
  it('two async initialization calls cannot install overlapping acquisitions on the same link',async()=>{
    const {CapacitorBleDirectRecordLink}=await import('./transport'),init=deferred();
    native.initialize.mockImplementationOnce(()=>init.promise);
    const link=new CapacitorBleDirectRecordLink(),a=link.connect(target).catch(e=>e);await turn();
    await link.connect({...target,device:{deviceId:'peer-B'}});init.resolve();
    expect(await a).toMatchObject({message:'BLE_DIRECT_CONNECT_CANCELLED'});
    expect(native.connect).toHaveBeenCalledOnce();link.captureGeneration()();await link.disconnect();
  });
  it('same-link successor still awaits the original closing acquisition before acquiring B',async()=>{
    const {CapacitorBleDirectRecordLink}=await import('./transport'),close=deferred();
    const link=new CapacitorBleDirectRecordLink();await link.connect(target);
    const owner=link.captureRetirementOwner();native.disconnect.mockImplementationOnce(()=>close.promise);
    const closing=owner.close(),next=link.connect({...target,device:{deviceId:'peer-B'}});await turn();
    expect(native.connect).toHaveBeenCalledOnce();close.resolve();await closing;await next;
    expect(native.connect).toHaveBeenCalledTimes(2);link.captureGeneration()();await link.disconnect();
  });
});
