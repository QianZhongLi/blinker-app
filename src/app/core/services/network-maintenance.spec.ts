import '@angular/compiler';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {BehaviorSubject,Subject} from 'rxjs';
import {createHmac,webcrypto} from 'node:crypto';
const memory=vi.hoisted(()=>new Map<string,string>());
const plugin=vi.hoisted(()=>({getCapabilities:vi.fn(),requestPermissions:vi.fn(),createDevice:vi.fn(),connect:vi.fn(),sendCustomData:vi.fn(),clearState:vi.fn()}));
vi.mock('capacitor-wifiprov',()=>({WiFiProv:plugin}));
vi.mock('@capacitor/core',async original=>{const v=await original<typeof import('@capacitor/core')>();return {...v,Capacitor:{...v.Capacitor,isNativePlatform:()=>true}};});
vi.mock('@aparajita/capacitor-secure-storage',()=>({SecureStorage:{keys:async()=>[...memory.keys()],getItem:async(k:string)=>memory.get(k)??null,
  setItem:async(k:string,v:string)=>{memory.set(k,v);},removeItem:async(k:string)=>{memory.delete(k);}}}));
vi.mock('../injectable/server.interceptor',async()=>{const {HttpContextToken}=await import('@angular/common/http');return {GATEWAY_NO_AUTH_REPLAY:new HttpContextToken(()=>false)};});
vi.mock('../bluetooth/scan',()=>({bleScanner:{acquireExclusive:vi.fn()}}));
import {bleScanner} from '../bluetooth/scan';
import {DeviceV2BleService} from './device-v2-ble.service';
import {NetworkMaintenanceService,MaintenanceNativeConnection,maintenanceWindow} from './network-maintenance.service';
import {CapacitorBleControllerCredentialStore,BleControllerCredential} from '../device-v2/ble-direct/credential-store';
import {BleDirectSession} from '../device-v2/ble-direct/session';
import {BleDirectCrypto,concatBytes,DirectSecureInitiator,directAuthTranscript} from '../device-v2/ble-direct/crypto';
import {BleDirectSecureChannel} from '../device-v2/ble-direct/secure-channel';
import {API} from '../../configs/api.config';
import {Bbp2MessageKind,Bbp2FrameFlag,Bbp2Frame,decodeFrame,encodeFrame} from '../protocol/device-v2';
import {ProvisionModePage} from '../../sections/device/provision-mode/provision-mode.page';

const bytes=(n:number,v:number)=>new Uint8Array(n).fill(v),id='device_11111111-1111-4111-8111-111111111111';
const caps=()=>({platform:'android',customEndpoints:true,customEndpointCapabilities:[{endpoint:'blinker-maint-v1',ble:true,softApSdkManaged:true,softApSystemConnected:false,initialCloudCandidate:false}]});
const defer=<T=void>()=>{let resolve!:(v:T)=>void,reject!:(e:unknown)=>void;const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const turn=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};
const services:DeviceV2BleService[]=[];
beforeEach(()=>{memory.clear();vi.clearAllMocks();plugin.getCapabilities.mockResolvedValue(caps());
  plugin.requestPermissions.mockResolvedValue({bluetooth:'granted',location:'granted'});
  plugin.createDevice.mockResolvedValue({id:'owned',name:'BLINKER_111111111111',transport:'ble',security:1});
  plugin.connect.mockResolvedValue({id:'owned',name:'BLINKER_111111111111',transport:'ble',security:1});plugin.clearState.mockResolvedValue(undefined);
  vi.mocked(bleScanner.acquireExclusive).mockResolvedValue(vi.fn());
  vi.spyOn(BleDirectCrypto.prototype,'random').mockImplementation(n=>bytes(n,4));
});
afterEach(()=>{for(const s of services.splice(0))s.ngOnDestroy();vi.restoreAllMocks();vi.useRealTimers();});

// Actual DeviceV2BleService + scoped credential store + exchange/codec/HMAC +
// DirectSession/normal coordinator. Native transport and Method2 acquisition
// only are controlled here; the separate client fixture covers actual Method2/AES.
async function harness(enabled=true,encrypted=false){
  const data={auth:{uuid:'owner'},user:{id:'owner'},sessionEpoch:1,authDataChanged:new Subject<void>(),deviceDataLoader:new BehaviorSubject(false),
    getDevice:()=>({deviceName:id,id,config:{mode:'bbp2',isShared:false,isPreview:false,disabled:false}})};
  const store=new CapacitorBleControllerCredentialStore(()=>({authority:API.BASE_URL,accountId:data.auth.uuid}));
  const credential:BleControllerCredential={state:'active',source:'wifiprov',logicalDeviceId:id,deviceInstanceId:bytes(16,0x11),controllerId:bytes(16,0x22),
    controllerSecret:bytes(32,0x43),accessEpoch:1,credentialVersion:1,permissions:15,intentId:new Uint8Array(),commitId:new Uint8Array(),receipt:new Uint8Array()};
  await store.save(credential);
  const visibility=new BehaviorSubject(true);
  const ble=new DeviceV2BleService({} as never,{} as never,data as never,{active:visibility} as never,false,
    {contract:'admin-ble-tasks/3',sealed:false,bindings:[]},enabled);services.push(ble);
  let q=new Uint8Array(),origin:Uint8Array|undefined;const server=bytes(16,0x55),digest=bytes(32,0x66);
  let nativeState=3,directState=1,dropProof=false,hold:Promise<void>|undefined;
  let encryptHook: (()=>Promise<void>) | undefined, encryptCalls=0;
  let pendingCollect=false,acceptedMailbox:Uint8Array|undefined,collectArmed=false;
  const recordSends=vi.fn();
  const wireCalls:{carrier:string;body:Uint8Array}[]=[];
  const mac=(domain:string)=>new Uint8Array(createHmac('sha256',bytes(32,0x43)).update(domain).update(bytes(16,0x11)).update(q).update(server).update(digest).digest());
  const wire=async(body:Uint8Array,carrier:string):Promise<Uint8Array>=>{
    wireCalls.push({carrier,body:body.slice()});if(hold)await hold;
    if(body[1]===1){q=body.slice();return concatBytes(Uint8Array.of(1,0x81),server,digest,mac('blinker.provision-mode.challenge.v1'));}
    if(body[1]===3&&acceptedMailbox){collectArmed=true;return acceptedMailbox;}
    if(body[1]!==2)throw Error('unexpected');
    if(dropProof&&q[2]===1)throw Error('native outcome unknown');
    expect(body.subarray(18)).toEqual(mac(q[2]===1?'blinker.provision-mode.mutate.v1':'blinker.provision-mode.query.v1'));
    origin??=digest.slice();const out=new Uint8Array(117);out.set([1,0x82,carrier==='direct'?directState:nativeState,q[3],0]);
    out.set(q.subarray(28,44),5);out.set(origin,21);out.set(digest,53);const binding=mac('blinker.provision-mode.response.v1');
    out.set(createHmac('sha256',binding).update(out.subarray(0,85)).digest(),85);
    if(pendingCollect&&q[2]===1){acceptedMailbox=out;return Uint8Array.of(1,0x80);}return out;
  };
  const sessions:BleDirectSession[]=[];
  const ensure=vi.spyOn(ble,'ensureReady').mockImplementation(async()=>{
    const waiting:{resolve(v:Bbp2Frame):void;reject(e:Error):void}[]=[],queue:Bbp2Frame[]=[];let seq=0;
    const channel={logicalDeviceId:id,createFrame:(kind:Bbp2MessageKind,flags:number,body:Uint8Array)=>({kind,flags,body,sequence:++seq}),
      receive:()=>queue.length?Promise.resolve(queue.shift()!):new Promise<Bbp2Frame>((resolve,reject)=>waiting.push({resolve,reject})),
      sendNetworkMaintenance:async(f:Bbp2Frame,w:{check():void})=>{w.check();await channel.send(f);w.check();},
      send:async(f:Bbp2Frame)=>{expect(f.kind).toBe(Bbp2MessageKind.NetworkMaintenance);const body=await wire(f.body,'direct');
        const r={...f,body,flags:Bbp2FrameFlag.IsResponse},w=waiting.shift();if(w)w.resolve(r);else queue.push(r);},
      close:vi.fn(async()=>{for(const w of waiting.splice(0))w.reject(Error('closed'));})};
    const session=new BleDirectSession(channel,undefined,100,undefined,undefined,true);sessions.push(session);
    let actualSession=session;
    if(encrypted){
      await session.close();
      const crypt=new BleDirectCrypto(webcrypto as unknown as Crypto),serverCrypt=new BleDirectCrypto(webcrypto as unknown as Crypto),text=(s:string)=>new TextEncoder().encode(s);
      const context={controllerId:credential.controllerId,domain:2,accessEpoch:1,credentialVersion:1,permissions:15,clientNonce:bytes(16,4),deviceNonce:bytes(16,5)};
      const secure=await DirectSecureInitiator.create(crypt,credential.controllerSecret,context);
      const material=await serverCrypt.hkdf(await serverCrypt.sha256(text('BLINKER-DIRECT-AUTH/1'),directAuthTranscript(context)),credential.controllerSecret,text('BLINKER-DIRECT-SESSION/1'),96);
      const originalEncrypt=crypt.aesGcmEncrypt.bind(crypt);
      vi.spyOn(crypt,'aesGcmEncrypt').mockImplementation(async(...args)=>{const result=await originalEncrypt(...args);encryptCalls++;await encryptHook?.();return result;});
      const received:Uint8Array[]=[],awaiting:{resolve(v:Uint8Array):void;reject(e:Error):void}[]=[];let outgoing=0;
      const nonce=(prefix:Uint8Array,n:number)=>{const out=new Uint8Array(12);out.set(prefix);new DataView(out.buffer).setUint32(8,n);return out;};
      const link={connect:vi.fn(),waitForMode:vi.fn(),disconnect:vi.fn(async()=>{for(const w of awaiting.splice(0))w.reject(Error('closed'));}),
        receiveRecord:()=>received.length?Promise.resolve(received.shift()!):new Promise<Uint8Array>((resolve,reject)=>awaiting.push({resolve,reject})),
        sendRecord:async(record:Uint8Array)=>{
          recordSends(record.slice());const header=record.slice(0,8),n=new DataView(record.buffer,record.byteOffset).getUint32(4);
          const raw=await serverCrypt.aesGcmDecrypt(material.slice(0,32),nonce(material.slice(64,72),n),
            concatBytes(text('BLINKER-DIRECT-RECORD/1'),Uint8Array.of(1),material.slice(80),header),record.slice(8));
          const f=decodeFrame(raw),body=await wire(f.body,'direct');
          const reply=encodeFrame({...f,body,flags:Bbp2FrameFlag.IsResponse}),head=new Uint8Array(8),seq=outgoing++;
          head.set([0xd3,0x10]);new DataView(head.buffer).setUint16(2,reply.length);new DataView(head.buffer).setUint32(4,seq);
          const encoded=concatBytes(head,await serverCrypt.aesGcmEncrypt(material.slice(32,64),nonce(material.slice(72,80),seq),
            concatBytes(text('BLINKER-DIRECT-RECORD/1'),Uint8Array.of(2),material.slice(80),head),reply));
          const w=awaiting.shift();if(w)w.resolve(encoded);else received.push(encoded);
        }};
      actualSession=new BleDirectSession(new BleDirectSecureChannel(id,link,secure,512,0),undefined,100,undefined,undefined,true);
      sessions.push(actualSession);
    }
    Object.defineProperty(ble,'active',{configurable:true,writable:true,value:{context:{authority:API.BASE_URL,accountId:data.auth.uuid,sessionEpoch:data.sessionEpoch},logicalDeviceId:id,session:actualSession}});
  });
  // Production closeActive needs these detach callbacks even in a controlled acquisition.
  const initialEnsure=ensure.getMockImplementation()!;
  ensure.mockImplementation(async(...args)=>{await initialEnsure(...args);const active=Reflect.get(ble,'active');Object.assign(active,{detachState:()=>{},detachEvents:()=>{},detachErrors:()=>{}});});
  plugin.sendCustomData.mockImplementation(async({data:encoded}:{data:string})=>{
    const result=await wire(Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),'native');
    return {base64:btoa(String.fromCharCode(...result)),data:'',encoding:'base64'};
  });
  const service=new NetworkMaintenanceService(ble,enabled);
  return {ble,service,ensure,store,data,visibility,wireCalls,sessions,credential,recordSends,
    afterEncrypt(hook:()=>Promise<void>){encryptHook=hook;},encryptCalls:()=>encryptCalls,
    collectFinal(){pendingCollect=true;},collectArmed:()=>collectArmed,
    loseProof(){dropProof=true;},directReady(){dropProof=false;directState=3;},hold(p:Promise<void>){hold=p;},nativeUnknown(){nativeState=4;}};
}
describe('normal network-maintenance lifecycle',()=>{
  it.each(['scope','ownership'])('real start/store/source/DirectSession/SecureChannel blocks final Accepted Collect when %s changes during AES',async cause=>{
    const h=await harness(true,true);h.collectFinal();
    h.afterEncrypt(async()=>{
      if(h.encryptCalls()!==3)return;
      if(cause==='scope')await h.store.save({...h.credential});
      else {const prior=h.data.getDevice;h.data.getDevice=()=>({...prior(),config:{...prior().config,isShared:true}});}
    });
    await expect(h.service.start(id,'ble')).rejects.toThrow();
    expect(h.recordSends).toHaveBeenCalledTimes(2); // Begin + Proof only. No native Collect that arms the SDK intent.
    expect(h.wireCalls.map(r=>r.body[1])).toEqual([1,2]);expect(h.collectArmed()).toBe(false);
    expect(plugin.createDevice).not.toHaveBeenCalled();
  });
  it('default off performs zero plugin or Direct I/O',async()=>{
    const h=await harness(false);await expect(h.service.start(id,'ble')).rejects.toThrow('UNSUPPORTED');
    expect(plugin.getCapabilities).not.toHaveBeenCalled();expect(h.ensure).not.toHaveBeenCalled();
  });
  it('legacy plugin is rejected before opening Direct and does not clear another owner',async()=>{
    const h=await harness();plugin.getCapabilities.mockResolvedValue({customEndpoints:true});
    await expect(h.service.start(id,'ble')).rejects.toThrow('UNSUPPORTED');expect(h.ensure).not.toHaveBeenCalled();expect(plugin.clearState).not.toHaveBeenCalled();
  });
  it('actual credential store with Control/Observe only cannot open the maintenance session',async()=>{
    const h=await harness();await expect(h.store.save({...h.credential,permissions:3})).rejects.toThrow('CREDENTIAL_INVALID');
    let altered=0;for(const [key,value]of memory){const row=JSON.parse(value);if(row.permissions===15){row.permissions=3;memory.set(key,JSON.stringify(row));altered++;}}
    expect(altered).toBe(1);
    await expect(h.service.start(id,'ble')).rejects.toThrow();expect(h.ensure).not.toHaveBeenCalled();expect(h.wireCalls).toEqual([]);
  });
  it('reuses the exact already-authenticated capable session, without competing for a second admission',async()=>{
    const h=await harness();await h.ensure(id);const count=h.ensure.mock.calls.length;
    const op=await h.service.start(id,'ble');expect(op.state).toBe('accepted');expect(h.ensure).toHaveBeenCalledTimes(count);
  });
  it('actual scoped root/DirectSession mutation then target query never resends mutation',async()=>{
    const h=await harness();const started=await h.service.start(id,'softap');expect(started.state).toBe('accepted');
    const ready=await h.service.query(id,started.operationId,'pop','ap-pass');expect(ready.state).toBe('ready');
    expect(plugin.createDevice).toHaveBeenCalledWith(expect.objectContaining({name:'BLINKER_111111111111',transport:'softap',security:1}));
    expect(h.wireCalls.filter(r=>r.body[1]===1).map(r=>r.body[2])).toEqual([1,2]);
    await h.service.leave();expect(plugin.clearState).toHaveBeenCalledOnce();
  });
  it('Begin/Proof loss remains UNKNOWN and explicit new-Direct query uses the SAME opId without mutation replay',async()=>{
    const h=await harness();h.loseProof();await expect(h.service.start(id,'ble')).rejects.toThrow();
    const op=h.service.current(id)!;expect(op.state).toBe('unknown');
    await expect(h.service.start(id,'ble')).rejects.toThrow('QUERY_ORIGINAL');
    h.directReady();const result=await h.service.queryDirect(id,op.operationId);expect(result.state).toBe('ready');expect(h.ensure).toHaveBeenCalledTimes(2);
    const begin=h.wireCalls.filter(r=>r.body[1]===1);expect(begin.map(r=>r.body[2])).toEqual([1,2]);
    expect(begin[1].body.subarray(28,44)).toEqual(begin[0].body.subarray(28,44));expect(plugin.createDevice).not.toHaveBeenCalled();
  });
  it('query preflight failure has 0 acquire/0 native device/0 clearState against a foreign owner',async()=>{
    const h=await harness(),op=await h.service.start(id,'ble');plugin.getCapabilities.mockRejectedValueOnce(Error('bad capabilities'));
    await expect(h.service.query(id,op.operationId,'','')).rejects.toThrow();await turn();
    expect(bleScanner.acquireExclusive).not.toHaveBeenCalled();expect(plugin.createDevice).not.toHaveBeenCalled();expect(plugin.clearState).not.toHaveBeenCalled();
  });
  it.each(['root','account','account-ABA'])('retires pending query on %s change without late ready',async cause=>{
    const h=await harness(),op=await h.service.start(id,'ble'),held=defer();h.hold(held.promise);
    const query=h.service.query(id,op.operationId,'','').catch(e=>e);await vi.waitFor(()=>expect(plugin.sendCustomData).toHaveBeenCalled());
    if(cause==='root')await h.store.save({...h.credential,accessEpoch:2});else{h.data.sessionEpoch+=cause==='account-ABA'?2:1;if(cause==='account')h.data.auth={uuid:'new-owner'};}
    held.resolve();expect(await query).toBeInstanceOf(Error);expect(()=>h.service.current(id)).toThrow();await h.service.leave();
  });
  it('normal page confirmation calls the actual coordinator and keeps unknown on lost reply',async()=>{
    const h=await harness();h.loseProof();const dialog={present:vi.fn(async()=>{}),onDidDismiss:async()=>({role:'confirm'}),dismiss:vi.fn(async()=>true)};
    const page=new ProvisionModePage({snapshot:{paramMap:{get:()=>id}}} as never,h.service,{create:async()=>dialog} as never,{markForCheck:()=>{}} as never);
    page.ngOnInit();await page.start();expect(page.operation?.state).toBe('unknown');expect(page.unresolved).toBe(true);
    await page.start();expect(h.wireCalls.filter(r=>r.body[1]===1)).toHaveLength(1);page.ngOnDestroy();await turn();
  });
  it('a destroyed old page cannot retire a newly claimed page or its target connection',async()=>{
    const h=await harness(),old=h.service.claimView(),op=await h.service.start(id,'ble',old);
    await h.service.leave(old);const current=h.service.claimView();
    await h.service.query(id,op.operationId,'','',current);
    const closes=plugin.clearState.mock.calls.length;await h.service.leave(old);
    expect(plugin.clearState).toHaveBeenCalledTimes(closes);
    await expect(h.service.query(id,op.operationId,'','',old)).rejects.toThrow('RETIRED');
    expect((await h.service.query(id,op.operationId,'','',current)).state).toBe('ready');await h.service.leave(current);
  });
  it('a page leave during native exchange fences its late ready result',async()=>{
    const h=await harness(),owner=h.service.claimView(),op=await h.service.start(id,'ble',owner),held=defer();h.hold(held.promise);
    const pending=h.service.query(id,op.operationId,'','',owner).catch(e=>e);await vi.waitFor(()=>expect(plugin.sendCustomData).toHaveBeenCalled());
    const close=h.service.leave(owner);held.resolve();expect(await pending).toBeInstanceOf(Error);await close;
    expect(h.service.current(id)?.state).toBe('unknown');expect(plugin.clearState).toHaveBeenCalledOnce();
  });
  it('current owned-device eligibility is rechecked before publishing a pending native result',async()=>{
    const h=await harness(),op=await h.service.start(id,'ble'),held=defer();h.hold(held.promise);
    const p=h.service.query(id,op.operationId,'','').catch(e=>e);await vi.waitFor(()=>expect(plugin.sendCustomData).toHaveBeenCalled());
    const prior=h.data.getDevice;h.data.getDevice=()=>({...prior(),config:{...prior().config,isShared:true}});
    held.resolve();expect(await p).toBeInstanceOf(Error);expect(()=>h.service.current(id)).toThrow('ADMIN_REQUIRED');await h.service.leave();
  });
  it('native preflight permission denial through actual query does not clear a foreign owner',async()=>{
    const h=await harness(),op=await h.service.start(id,'ble');plugin.requestPermissions.mockResolvedValue({bluetooth:'denied'});
    await expect(h.service.query(id,op.operationId,'','')).rejects.toThrow('PERMISSION');await turn();
    expect(bleScanner.acquireExclusive).not.toHaveBeenCalled();expect(plugin.clearState).not.toHaveBeenCalled();
  });
});
describe('actual native maintenance owner',()=>{
  it('a retired deadline after exclusive acquire releases only that lease, without creating or clearing a device',async()=>{
    const release=vi.fn();let live=true;
    const native=new MaintenanceNativeConnection(plugin as never,async()=>{queueMicrotask(()=>{live=false;});return release;});
    await expect(native.connect('ble','BLINKER_111111111111','','',
      {check(){if(!live)throw Error('expired');},remaining:()=>1000})).rejects.toThrow('expired');
    await native.close();expect(release).toHaveBeenCalledOnce();expect(plugin.createDevice).not.toHaveBeenCalled();expect(plugin.clearState).not.toHaveBeenCalled();
  });
  it('checks the original root/window in the actual custom-endpoint dispatch microtask',async()=>{
    const native=new MaintenanceNativeConnection(plugin as never,async()=>vi.fn());
    await native.connect('ble','BLINKER_111111111111','','',maintenanceWindow(1000));let live=true;
    const p=native.exchange(Uint8Array.of(1,3),{check(){if(!live)throw Error('root retired');},remaining:()=>1000});live=false;
    await expect(p).rejects.toThrow('root retired');expect(plugin.sendCustomData).not.toHaveBeenCalled();await native.close();
  });
  it('prelease permission denial cannot close a foreign WiFiProv owner',async()=>{
    plugin.requestPermissions.mockResolvedValue({bluetooth:'denied'});const acquire=vi.fn(),native=new MaintenanceNativeConnection(plugin as never,acquire);
    await expect(native.connect('ble','BLINKER_111111111111','','',maintenanceWindow(1000))).rejects.toThrow('PERMISSION');await native.close();
    expect(acquire).not.toHaveBeenCalled();expect(plugin.clearState).not.toHaveBeenCalled();
  });
  it('late queued acquire only releases its own lease, without touching another native device',async()=>{
    const acquired=defer<()=>void>(),release=vi.fn(),native=new MaintenanceNativeConnection(plugin as never,()=>acquired.promise);
    const connected=native.connect('ble','BLINKER_111111111111','','',maintenanceWindow(5000)).catch(e=>e);await turn();
    const closed=native.close();acquired.resolve(release);await closed;expect(await connected).toBeInstanceOf(Error);
    expect(release).toHaveBeenCalledOnce();expect(plugin.createDevice).not.toHaveBeenCalled();expect(plugin.clearState).not.toHaveBeenCalled();
  });
  it('pending native connect is drained before exact-once clear/lease release',async()=>{
    const connecting=defer(),release=vi.fn();plugin.connect.mockReturnValue(connecting.promise);
    const native=new MaintenanceNativeConnection(plugin as never,async()=>release);
    const connected=native.connect('ble','BLINKER_111111111111','','',maintenanceWindow(5000)).catch(e=>e);
    await vi.waitFor(()=>expect(plugin.connect).toHaveBeenCalled());const close=native.close();expect(native.close()).toBe(close);
    await turn();expect(plugin.clearState).not.toHaveBeenCalled();expect(release).not.toHaveBeenCalled();
    connecting.resolve();await connected;await close;expect(plugin.clearState).toHaveBeenCalledOnce();expect(release).toHaveBeenCalledOnce();
  });
  it('clear failure retains the original exclusive owner and sticky rejection',async()=>{
    const release=vi.fn(),native=new MaintenanceNativeConnection(plugin as never,async()=>release);
    await native.connect('ble','BLINKER_111111111111','','',maintenanceWindow(1000));plugin.clearState.mockRejectedValueOnce(Error('unknown'));
    const p=native.close();await expect(p).rejects.toThrow('unknown');expect(native.close()).toBe(p);expect(release).not.toHaveBeenCalled();
  });
});
