import '@angular/compiler';
import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
import {webcrypto} from 'node:crypto';
import {BleDirectClient} from './client';
import {BleDirectSession} from './session';
import {BleDirectCrypto,controllerAuthProof,directAuthTranscript,concatBytes} from './crypto';
import {BleDirectRecordLink,BleDirectTarget} from './transport';
import {BleApplicationMode,base64UrlEncode} from './wire';
import {CborReader,encodeCanonicalArray as a,encodeCanonicalUnsigned as u,encodeCanonicalByteString as b,
 encodeCanonicalTextString as t,encodeCanonicalMap as m,decodeFrame,encodeFrame} from '../../protocol/device-v2';
import {Bbp2MessageKind as Kind,Bbp2FrameFlag} from '../../protocol/device-v2/types';
import {DIRECT_ADMIN_TASK_FEATURES} from '../../protocol/device-v2/direct-hello';
import {decodeAdminTaskChallenge} from './admin-task-result';
import type {AdminTaskPrivateLease} from './admin-task-private-holder';
import type {AdminTaskIntent} from './admin-task-typed-grant';
import {CapacitorBleControllerCredentialStore,BleControllerCredential} from './credential-store';
import {Capacitor} from '@capacitor/core';
import {SecureStorage} from '@aparajita/capacitor-secure-storage';
const storedValues=vi.hoisted(()=>new Map<string,string>());
vi.mock('@aparajita/capacitor-secure-storage',()=>({SecureStorage:{
 keys:vi.fn(async()=>[...storedValues.keys()]),getItem:vi.fn(async(k:string)=>storedValues.get(k)??null),
 removeItem:vi.fn(async(k:string)=>{storedValues.delete(k);}),setItem:vi.fn(async(k:string,v:string)=>{storedValues.set(k,v);})}}));

const bytes=(n:number,v=1)=>new Uint8Array(n).fill(v),text=(s:string)=>new TextEncoder().encode(s);
const authority={deviceInstanceId:bytes(16,2),taskScope:bytes(16,3),rootDigest:bytes(32,4)};
const frame=(kind:Kind,sequence:number,body:Uint8Array)=>encodeFrame({kind,sequence,body,flags:Bbp2FrameFlag.IsResponse});
const carrier=(op:number,body:Uint8Array)=>a([u(1),u(op),b(body)]);
function header(length:number,seq:number){const out=bytes(8,0);out.set([0xd3,0x10]);const d=new DataView(out.buffer);d.setUint16(2,length);d.setUint32(4,seq);return out;}
function nonce(prefix:Uint8Array,seq:number){const out=bytes(12,0);out.set(prefix);new DataView(out.buffer).setUint32(8,seq);return out;}

// Real production Client + Method2 HMAC + actual DirectSecureInitiator AES-GCM +
// SecureChannel demux + holder. Only manifest synchronization and native record
// transport are controlled. Registered cases use the actual credential store
// and shared-root decoder over synthetic in-memory native storage, never HTTP/hardware.
async function fixture(options:{enabled?:boolean;features?:number;badMac?:boolean;wrongSeq?:boolean;tamper?:boolean;proofFirst?:boolean;
 registered?:boolean;pending?:boolean;dropSource?:boolean;metadataOnly?:boolean;
 beforeAuthentication?:(context:{crypto:BleDirectCrypto;store:CapacitorBleControllerCredentialStore;rootRef:string;link:BleDirectRecordLink;retireAccount():void;retireAccountABA():void})=>void;
 beforeConnect?:(store:CapacitorBleControllerCredentialStore,rootRef:string,targetId:string)=>Promise<void>}={}) {
 const crypto=new BleDirectCrypto(webcrypto as unknown as Crypto);
 vi.spyOn(crypto,'random').mockImplementation(n=>bytes(n,1));
 vi.spyOn(BleDirectSession.prototype,'synchronize').mockResolvedValue(undefined);
 const credential:BleControllerCredential={state:'active',source:options.metadataOnly?'access-registration':'enrollment',logicalDeviceId:'device_11111111-1111-4111-8111-111111111111',deviceInstanceId:authority.deviceInstanceId,
  accessEpoch:1,controllerId:bytes(16,5),controllerSecret:bytes(32,6),credentialVersion:1,permissions:15,
  intentId:bytes(16,7),commitId:bytes(16,8),receipt:bytes(1,9)};
 const secret=credential.controllerSecret.slice(), context={controllerId:credential.controllerId,domain:2,accessEpoch:1,
  credentialVersion:1,permissions:15,clientNonce:bytes(16,1),deviceNonce:bytes(16,10)};
 const proof=await controllerAuthProof(crypto,secret,context,'device');
 const material=await crypto.hkdf(await crypto.sha256(text('BLINKER-DIRECT-AUTH/1'),directAuthTranscript(context)),secret,text('BLINKER-DIRECT-SESSION/1'),96);
 const binding=material.slice(80,96);let serverSequence=0,received=0,generation=1,connected=false,scope=true,account=true,accountEpoch=1;
 const originalEpoch=accountEpoch,checkAccount=()=>{if(!account||accountEpoch!==originalEpoch)throw Error('account retired');};
 const records:Uint8Array[]=[],waiters:Array<{resolve(v:Uint8Array):void;reject(e:Error):void}>=[];
 const push=(record:Uint8Array)=>{const w=waiters.shift();if(w)w.resolve(record);else records.push(record);};
 const encryptServer=async(plaintext:Uint8Array)=>{const seq=serverSequence++,h=header(plaintext.length,seq);
  return concatBytes(h,await crypto.aesGcmEncrypt(material.slice(32,64),nonce(material.slice(72,80),seq),
   concatBytes(text('BLINKER-DIRECT-RECORD/1'),Uint8Array.of(2),binding,h),plaintext));};
 const sendServer=async(kind:Kind,seq:number,body:Uint8Array)=>{const raw=await encryptServer(frame(kind,seq,body));if(options.tamper&&kind===Kind.TaskManagement&&taskSends.at(-1)?.op===3)raw[raw.length-1]^=1;push(raw);};
 let challenge:Uint8Array|undefined;const taskSends:Array<{op:number;sequence:number}>=[];
 const hello=(features=0)=>m([[0,u(0)],[1,a([u(2)])],[2,u(0x22e3|features)],[3,u(512)],[4,u(512)],[8,a([u(2)])],[9,u(4)]]);
 const link:BleDirectRecordLink={
  connect:vi.fn(async()=>{connected=true;}),waitForMode:vi.fn(async()=>{throw Error('unused');}),
  maxPacketSize:async()=>20,
  captureGeneration:vi.fn(()=>{const captured=generation;const check=()=>{if(!connected||captured!==generation)throw Error('retired');};check();return check;}),
  captureRetirementOwner:()=>{let closing:Promise<void>|undefined;return {assertOwned:()=>{if(!connected)throw Error('owner retired');},
   close:()=>closing??(closing=link.disconnect())};},
  disconnect:vi.fn(async()=>{connected=false;generation++;for(const w of waiters.splice(0))w.reject(Error('closed'));}),
  receiveRecord:()=>records.length?Promise.resolve(records.shift()!):new Promise((resolve,reject)=>waiters.push({resolve,reject})),
  sendRecord:vi.fn(async(record:Uint8Array)=>{
   received++;
   if(received<=3){const f=decodeFrame(record);
    if(received===1)push(frame(Kind.Hello,f.sequence,hello()));
    if(received===2){const payload=concatBytes(Uint8Array.of(0x81),context.deviceNonce,Uint8Array.of(0,0,0,15),proof);push(frame(Kind.AuthResult,f.sequence,m([[0,u(2)],[1,u(0)],[2,b(payload)]])));}
    if(received===3)push(frame(Kind.AuthResult,f.sequence,m([[0,u(2)],[1,u(1)]])));
    return;
   }
   const h=record.slice(0,8),seq=new DataView(record.buffer,record.byteOffset).getUint32(4);
   const raw=await crypto.aesGcmDecrypt(material.slice(0,32),nonce(material.slice(64,72),seq),
    concatBytes(text('BLINKER-DIRECT-RECORD/1'),Uint8Array.of(1),binding,h),record.slice(8));
   const f=decodeFrame(raw);
   if(f.kind===Kind.Hello){await sendServer(Kind.Hello,f.sequence,hello(options.features??DIRECT_ADMIN_TASK_FEATURES));return;}
   expect(f.kind).toBe(Kind.TaskManagement);const r=new CborReader(f.body);expect(r.readArraySize(3)).toBe(3);expect(r.readUnsigned()).toBe(1);
   const op=r.readUnsigned(),body=r.readBytes(197);r.finish();taskSends.push({op,sequence:f.sequence});
   if(op===2){const p=new CborReader(body);p.readArraySize(4);p.readUnsigned();const req=p.readBytes(16);
    const digest=await crypto.sha256(a([t('blinker.task-read.v1'),b(authority.rootDigest),body]));
    challenge=a([u(1),b(authority.deviceInstanceId),b(authority.taskScope),b(authority.rootDigest),b(bytes(16,20+taskSends.length)),b(req),b(digest)]);
    await sendServer(Kind.TaskManagement,f.sequence,carrier(4,challenge));
   } else {
    expect(op).toBe(3);const c=decodeAdminTaskChallenge(challenge!);
    const fields=a([u(1),u(2),u(2),b(c.requestId),u(1),u(0),Uint8Array.of(0xf6)]);
    const mac=await crypto.hmac(secret,a([t('blinker.task-result.v1'),challenge!,fields]));if(options.badMac)mac[0]^=1;
    const result=a([u(1),u(2),u(2),b(c.requestId),u(1),u(0),Uint8Array.of(0xf6),b(mac)]);
    const side=a([u(1),b(c.requestId),b(c.nonce),b(await crypto.sha256(result)),b(bytes(16,11)),b(binding),b(bytes(32,12))]);
    const responseSequence=options.wrongSeq?f.sequence+1:f.sequence;
    if(options.proofFirst)await sendServer(Kind.AdminBleTaskDeviceProof,responseSequence,side);
    await sendServer(Kind.TaskManagement,responseSequence,carrier(5,result));
    if(!options.proofFirst)await sendServer(Kind.AdminBleTaskDeviceProof,responseSequence,side);
   }
  }),
 };
 const actualStore=new CapacitorBleControllerCredentialStore(()=>{checkAccount();return {authority:'http://synthetic.invalid',accountId:'synthetic'};});
 const sourceId=credential.logicalDeviceId,targetId=options.registered?'ble_AAECAwQFBgcICQoLDA0ODw':sourceId,rootRef=base64UrlEncode(bytes(16,14));
 const loaded:BleControllerCredential[]=[];
 if(options.registered){
  vi.spyOn(Capacitor,'isNativePlatform').mockReturnValue(true);
  await actualStore.save({...credential,source:'wifiprov',cloudContext:{credentialVersion:2,locator:base64UrlEncode(bytes(16,15))},
   intentId:new Uint8Array(),commitId:new Uint8Array(),receipt:new Uint8Array()});
  const intentId=base64UrlEncode(bytes(16,7));
  await actualStore.prepareAccessRegistrationReference({sourceLogicalDeviceId:sourceId,targetLogicalDeviceId:targetId,
   rootBindingId:rootRef,bindingRevision:3,intentId,commitId:bytes(16,8),expectedRoot:{
    deviceInstanceId:base64UrlEncode(credential.deviceInstanceId),controllerId:base64UrlEncode(credential.controllerId),
    accessEpoch:1,credentialVersion:1,cloudCredentialVersion:2,
    adminFingerprint:base64UrlEncode(await crypto.adminFingerprint(credential.controllerId,credential.controllerSecret))}});
  if(!options.pending)await actualStore.confirmAccessRegistrationReference(targetId,intentId);
  if(options.dropSource)await actualStore.remove(sourceId);
  await options.beforeConnect?.(actualStore,rootRef,targetId);
  const load=actualStore.load.bind(actualStore);vi.spyOn(actualStore,'load').mockImplementation(async id=>{const c=await load(id);if(c)loaded.push(c);return c;});
 }
 const store=options.registered?actualStore:{load:async()=>structuredClone(credential),captureScope:vi.fn(()=>{const check=actualStore.captureScope(sourceId);return ()=>{if(!scope)throw Error('scope retired');check();};}),
  subscribeChanges:vi.fn((id:string,close:()=>void)=>actualStore.subscribeChanges(id,close))};
 const retireAccount=()=>{account=false;accountEpoch++;},retireAccountABA=()=>{account=true;accountEpoch+=2;};
 const client=new BleDirectClient(link,{} as any,store as any,crypto,undefined,options.enabled??true,checkAccount);
 options.beforeAuthentication?.({crypto,store:actualStore,rootRef,link,retireAccount,retireAccountABA});
 const session=await client.connect(targetId,{profile:{mode:BleApplicationMode.Direct}} as BleDirectTarget);
 function localIntent(n:number):AdminTaskIntent{return {operation:2,authority,prepare:a([u(1),b(bytes(16,n)),u(0),u(0xffffffff)])};}
 async function prepare(lease:AdminTaskPrivateLease,n=30){return lease.prepare(localIntent(n),new AbortController().signal,{wall:Date.now()+2000,monotonic:performance.now()+2000});}
 function grant(c:Uint8Array){const v=decodeAdminTaskChallenge(c);return a([u(2),b(v.deviceInstanceId),b(v.taskScope),b(v.nonce),b(v.requestId),b(v.operationDigest),u(8),u(0),u(1),u(1),b(bytes(64,13))]);}
 return {client,session,link,crypto,taskSends,prepare,grant,credential,store,actualStore,sourceId,targetId,rootRef,loaded,localIntent,retireGeneration:()=>{generation++;},retireScope:()=>{scope=false;},retireAccount,retireAccountABA};
}
beforeEach(()=>{storedValues.clear();vi.clearAllMocks();});
afterEach(()=>vi.restoreAllMocks());
describe('private typed BLE task production chain',()=>{
 it.each(['root','account','account-ABA'])('registered %s retirement during Method2 HMAC refuses the late authentication proof',async cause=>{
  let finish!:()=>void,entered=false,ctx!:Parameters<NonNullable<NonNullable<Parameters<typeof fixture>[0]>['beforeAuthentication']>>[0];
  const held=new Promise<void>(r=>{finish=r;});
  const pending=fixture({registered:true,beforeAuthentication:context=>{
   ctx=context;const original=ctx.crypto.hmac.bind(ctx.crypto);let calls=0;
   vi.spyOn(ctx.crypto,'hmac').mockImplementation(async(...args)=>{const result=await original(...args);
    if(++calls===1){entered=true;await held;}return result;});
  }}).catch(e=>e);
  await vi.waitFor(()=>expect(entered).toBe(true));
  expect(ctx.link.sendRecord).toHaveBeenCalledTimes(2);
  if(cause==='root')await ctx.store.invalidateRootReferences(ctx.rootRef);else if(cause==='account')ctx.retireAccount();else ctx.retireAccountABA();
  finish();expect(await pending).toBeInstanceOf(Error);
  expect(ctx.link.sendRecord).toHaveBeenCalledTimes(2);expect(ctx.link.disconnect).toHaveBeenCalledOnce();
 });
 it.each([false,true])('registered shared root reaches real Method2/AES/typed holder without Presence (source removed=%s)',async dropSource=>{
  const f=await fixture({registered:true,dropSource});try{
   const lease=f.client.captureAdminTaskPrivateLease(f.session)!;expect(lease).toBeDefined();
   const c=await f.prepare(lease),out=await lease.commit(f.grant(c),new AbortController().signal);
   expect(out.state).toBe('admin-client-verified');expect(out.serviceConfirmed).toBe(false);
   expect(f.taskSends.map(s=>s.op)).toEqual([2,3]);expect(f.loaded).toHaveLength(1);
   expect(f.loaded[0].source).toBe('access-registration');expect(f.loaded[0].registrationContext?.bindingRevision).toBe(3);
   expect(f.loaded[0].presenceBinding).toBeUndefined();expect(f.loaded[0].controllerSecret.every(v=>v===0)).toBe(true);
   expect(lease.peer?.deviceInstanceId).toBe(base64UrlEncode(authority.deviceInstanceId));
   const target=JSON.parse([...storedValues].find(([k])=>k.endsWith(f.targetId))![1]);
   expect(target.credential.state).toBe('active');expect(target.credential.source).toBe('access-registration');
   expect(target.credential.cloudContext).toBeUndefined();expect(target.credential.controllerSecret).toBeUndefined();
   const roots=[...storedValues.values()].map(v=>JSON.parse(v)).filter(v=>v.version===1);
   expect(roots).toHaveLength(1);expect(roots[0].registrationRoot.expectedRoot.cloudCredentialVersion).toBe(2);
   if(dropSource)expect([...storedValues.keys()].some(k=>k.endsWith(f.sourceId))).toBe(false);
  }finally{await f.session.close();}
 });
 it('registered pending/UNKNOWN cannot create a session or private holder',async()=>{
  await expect(fixture({registered:true,pending:true})).rejects.toThrow('ENROLLMENT_PENDING');
  const target=[...storedValues.values()].map(v=>JSON.parse(v)).find(v=>v.version===7&&v.credential.source==='access-registration');
  expect(target.credential.state).toBe('pending');
 });
 it('registered default off keeps ordinary authentication and exposes no lease',async()=>{
  const f=await fixture({registered:true,enabled:false});try{
   expect(f.link.sendRecord).toHaveBeenCalledTimes(3);expect(f.client.captureAdminTaskPrivateLease(f.session)).toBeUndefined();
   expect(f.link.captureGeneration).not.toHaveBeenCalled();
  }finally{await f.session.close();}
 });
 it('a copied access-registration source label cannot replace validated store provenance',async()=>{
  await expect(fixture({metadataOnly:true})).rejects.toThrow('REGISTRATION_ROOT_REQUIRED');
 });
 it('an inline registration credential cannot replace the actual shared-root reference',async()=>{
  await expect(fixture({registered:true,beforeConnect:async(_store,_ref,id)=>{
   const [k,raw]=[...storedValues].find(([k])=>k.endsWith(id))!,reference=JSON.parse(raw);
   const root=[...storedValues.values()].map(v=>JSON.parse(v)).find(v=>v.version===1);
   storedValues.set(k,JSON.stringify({...reference.credential,rootCredentialRef:reference.rootCredentialRef,
    controllerSecret:root.root.controllerSecret}));
  }})).rejects.toThrow('REGISTRATION_ROOT_REQUIRED');
 });
 it.each(['rootBindingId','bindingRevision','sourceLogicalDeviceId','deviceInstanceId','accessEpoch','controllerId',
  'credentialVersion','adminFingerprint','cloudCredentialVersion','owner','stale'])(
  'actual registered storage rejects %s mismatch before typed authentication',async field=>{
   await expect(fixture({registered:true,beforeConnect:async(_store,_ref,id)=>{
    const [k,raw]=[...storedValues].find(([k,v])=>field==='owner'?k.endsWith(id):JSON.parse(v).version===1)!;
    const v=JSON.parse(raw);
    if(field==='owner')v.accountId='different-account';
    else if(field==='stale')v.stale=true;
    else if(field==='rootBindingId')v.rootCredentialRef=base64UrlEncode(bytes(16,29));
    else if(field==='bindingRevision')v.registrationRoot.bindingRevision++;
    else if(field==='sourceLogicalDeviceId')v.registrationRoot.materialOwnerLogicalDeviceId='device_22222222-2222-4222-8222-222222222222';
    else v.registrationRoot.expectedRoot[field]=field==='accessEpoch'||field==='credentialVersion'?2:
     field==='cloudCredentialVersion'?0:base64UrlEncode(bytes(field==='adminFingerprint'?32:16,29));
    storedValues.set(k,JSON.stringify(v));
   }})).rejects.toThrow();
  });
 it('registered admission cannot be transferred onto a credential clone or another store instance',async()=>{
  const f=await fixture({registered:true});try{
   expect(()=>f.actualStore.captureAccessRegistrationScope({...f.loaded[0]})).toThrow('ROOT_REQUIRED');
   const other=new CapacitorBleControllerCredentialStore(()=>({authority:'http://synthetic.invalid',accountId:'synthetic'}));
   expect(()=>other.captureAccessRegistrationScope(f.loaded[0])).toThrow('ROOT_REQUIRED');
  }finally{await f.session.close();}
 });
 it.each(['rootBindingId','bindingRevision','sourceLogicalDeviceId','accessEpoch','controllerId','deviceInstanceId','commitId'])(
  'registered loaded %s mutation retires the real holder without Commit',async field=>{
   const f=await fixture({registered:true});try{
    const lease=f.client.captureAdminTaskPrivateLease(f.session)!,c=await f.prepare(lease),loaded=f.loaded[0];
    if(field==='bindingRevision')loaded.registrationContext!.bindingRevision++;
    else if(field==='rootBindingId')loaded.registrationContext!.rootBindingId=base64UrlEncode(bytes(16,29));
    else if(field==='sourceLogicalDeviceId')loaded.registrationContext!.sourceLogicalDeviceId='device_22222222-2222-4222-8222-222222222222';
    else if(field==='accessEpoch')loaded.accessEpoch++;
    else (loaded as any)[field][0]^=1;
    await expect(Promise.resolve().then(()=>lease.commit(f.grant(c),new AbortController().signal))).rejects.toThrow();
    expect(f.taskSends.map(s=>s.op)).toEqual([2]);await vi.waitFor(()=>expect(f.session.state).toBe('closed'));
   }finally{await f.session.close();}
  });
 it.each(['root','account','account-ABA'])('registered %s retirement during real AES prevents late native dispatch',async cause=>{
  const f=await fixture({registered:true});try{
   const lease=f.client.captureAdminTaskPrivateLease(f.session)!,original=f.crypto.aesGcmEncrypt.bind(f.crypto);
   let finish!:()=>void,entered=false;const held=new Promise<void>(r=>{finish=r;});
   vi.spyOn(f.crypto,'aesGcmEncrypt').mockImplementation(async(...args)=>{entered=true;await held;return original(...args);});
   const pending=f.prepare(lease).catch(e=>e);await vi.waitFor(()=>expect(entered).toBe(true));
   if(cause==='root')await f.actualStore.invalidateRootReferences(f.rootRef);else if(cause==='account')f.retireAccount();else f.retireAccountABA();
   finish();expect(await pending).toBeInstanceOf(Error);expect(f.taskSends).toHaveLength(0);
   await vi.waitFor(()=>expect(f.session.state).toBe('closed'));
  }finally{await f.session.close();}
 });
 it.each([false,true])('serial fresh captures and commits share the same authenticated session (proofFirst=%s)',async proofFirst=>{
  const f=await fixture({proofFirst});try{
   const first=f.client.captureAdminTaskPrivateLease(f.session)!;const c=await f.prepare(first);
   expect(()=>f.client.captureAdminTaskPrivateLease(f.session)).toThrow();
   const out=await first.commit(f.grant(c),new AbortController().signal);
   expect(out.state).toBe('admin-client-verified');expect(out.deviceKeyVerified).toBe(false);expect(out.serviceConfirmed).toBe(false);
   expect(()=>first.assertCurrent()).not.toThrow();
   const second=f.client.captureAdminTaskPrivateLease(f.session)!;expect(second).not.toBe(first);
   expect(()=>first.assertCurrent()).toThrow();
   await expect(first.commit(f.grant(c),new AbortController().signal)).rejects.toThrow();
   const c2=await f.prepare(second,31);await second.commit(f.grant(c2),new AbortController().signal);
   expect(f.taskSends.map(s=>s.op)).toEqual([2,3,2,3]);expect(new Set(f.taskSends.map(s=>s.sequence)).size).toBe(4);
   expect(f.link.connect).toHaveBeenCalledOnce();expect(f.link.disconnect).not.toHaveBeenCalled();
  }finally{await f.session.close();}
 });
 it('default false retains the legacy three record auth path and exposes no private lease',async()=>{
  const f=await fixture({enabled:false});try{expect(f.link.sendRecord).toHaveBeenCalledTimes(3);expect(f.client.captureAdminTaskPrivateLease(f.session)).toBeUndefined();
   expect(f.store.captureScope).not.toHaveBeenCalled();expect(f.store.subscribeChanges).not.toHaveBeenCalled();
   expect(f.link.captureGeneration).not.toHaveBeenCalled();
  }finally{await f.session.close();}
 });
 it('missing28 is an authentication failure, with no v1/cloud fallback',async()=>{
  await expect(fixture({features:(1<<25)|(1<<27)})).rejects.toThrow('ADMIN_TASK_TYPED_NEGOTIATION_REQUIRED');
 });
 for(const cause of ['retireGeneration','retireScope','retireAccount'] as const)it(`${cause} retires a pending lease without a Commit`,async()=>{
  const f=await fixture();try{const lease=f.client.captureAdminTaskPrivateLease(f.session)!;const c=await f.prepare(lease);f[cause]();
   await expect(Promise.resolve().then(()=>lease.commit(f.grant(c),new AbortController().signal))).rejects.toThrow();expect(f.taskSends.map(s=>s.op)).toEqual([2]);
   await vi.waitFor(()=>expect(f.session.state).toBe('closed'));expect(f.client.captureAdminTaskPrivateLease(f.session)).toBeUndefined();
  }finally{await f.session.close();}
 });
 for(const opt of [{badMac:true},{wrongSeq:true},{tamper:true}])it(`rejects real chain invalid evidence ${JSON.stringify(opt)}`,async()=>{
  const f=await fixture(opt);try{const lease=f.client.captureAdminTaskPrivateLease(f.session)!;const c=await f.prepare(lease);
   await expect(lease.commit(f.grant(c),new AbortController().signal)).rejects.toThrow();expect(f.taskSends.filter(s=>s.op===3)).toHaveLength(1);
   expect(f.client.captureAdminTaskPrivateLease(f.session)).toBeUndefined();
  }finally{await f.session.close();}
 });
 it('does not replace pending state or send a concurrent second Prepare',async()=>{
  const f=await fixture();try{const lease=f.client.captureAdminTaskPrivateLease(f.session)!;await f.prepare(lease);
   await expect(f.prepare(lease,31)).rejects.toThrow();expect(f.taskSends).toHaveLength(1);
  }finally{await f.session.close();}
 });
 it.each(['save','remove'])('actual credential %s retires this holder before storage settles, without reading real storage',async action=>{
  const f=await fixture();try{
   vi.spyOn(Capacitor,'isNativePlatform').mockReturnValue(true);
   vi.spyOn(SecureStorage,'removeItem').mockResolvedValue(undefined);
   const store=new CapacitorBleControllerCredentialStore(()=>({authority:'http://synthetic.invalid',accountId:'synthetic'}));
   const scope=store.captureScope('device_11111111-1111-4111-8111-111111111111');const lease=f.client.captureAdminTaskPrivateLease(f.session)!;await f.prepare(lease);
   if(action==='save')await store.save(f.credential);else await store.remove('device_11111111-1111-4111-8111-111111111111');expect(()=>scope()).toThrow();
   await vi.waitFor(()=>expect(f.session.state).toBe('closed'));
   expect(f.taskSends.map(s=>s.op)).toEqual([2]);expect(f.client.captureAdminTaskPrivateLease(f.session)).toBeUndefined();
  }finally{await f.session.close();}
 });
 it('an abort after Prepare retires the original attempt and never retries Commit',async()=>{
  const f=await fixture();try{const lease=f.client.captureAdminTaskPrivateLease(f.session)!;const c=await f.prepare(lease);
   const signal=new AbortController();signal.abort();await expect(Promise.resolve().then(()=>lease.commit(f.grant(c),signal.signal))).rejects.toThrow();
   expect(f.taskSends.map(s=>s.op)).toEqual([2]);
  }finally{await f.session.close();}
 });
 it.each([{authority:'http://synthetic.invalid',accountId:'another'},{authority:'http://another.invalid',accountId:'synthetic'}])('same logical ID written by other scope %j does not retire the actual current holder',async otherScope=>{
  const f=await fixture();try{
   vi.spyOn(Capacitor,'isNativePlatform').mockReturnValue(true);
   const other=new CapacitorBleControllerCredentialStore(()=>otherScope);
   const lease=f.client.captureAdminTaskPrivateLease(f.session)!;const c=await f.prepare(lease);await other.remove('device_11111111-1111-4111-8111-111111111111');
   lease.assertCurrent();expect((await lease.commit(f.grant(c),new AbortController().signal)).state).toBe('admin-client-verified');
   expect(f.link.disconnect).not.toHaveBeenCalled();
  }finally{await f.session.close();}
 });
 it('scope retirement during real AES encryption prevents native dispatch and late success',async()=>{
  const f=await fixture();try{
   const lease=f.client.captureAdminTaskPrivateLease(f.session)!;const original=f.crypto.aesGcmEncrypt.bind(f.crypto);
   let release!:()=>void;const held=new Promise<void>(r=>{release=r;});let entered=false;
   vi.spyOn(f.crypto,'aesGcmEncrypt').mockImplementation(async(...args)=>{entered=true;await held;return original(...args);});
   const pending=f.prepare(lease).catch(e=>e);await vi.waitFor(()=>expect(entered).toBe(true));f.retireScope();release();
   expect(await pending).toBeInstanceOf(Error);expect(f.taskSends).toHaveLength(0);
   await vi.waitFor(()=>expect(f.session.state).toBe('closed'));
  }finally{await f.session.close();}
 });
 it('expired original deadline refuses without dispatch, and a new capture cannot renew it',async()=>{
  const f=await fixture();try{const lease=f.client.captureAdminTaskPrivateLease(f.session)!;
   await expect(lease.prepare({operation:2,authority,prepare:a([u(1),b(bytes(16,30)),u(0),u(0xffffffff)])},new AbortController().signal,
    {wall:Date.now()-1,monotonic:performance.now()-1})).rejects.toThrow();
   expect(f.taskSends).toHaveLength(0);await vi.waitFor(()=>expect(f.session.state).toBe('closed'));
  }finally{await f.session.close();}
 });
 it('successful consumed lease retains exactly its original publication deadline, not Commit permission',async()=>{
  const f=await fixture();try{
   const lease=f.client.captureAdminTaskPrivateLease(f.session)!,deadline={wall:Date.now()+2000,monotonic:performance.now()+2000};
   const c=await lease.prepare(f.localIntent(30),new AbortController().signal,deadline);
   await lease.commit(f.grant(c),new AbortController().signal);expect(()=>lease.assertCurrent()).not.toThrow();
   await expect(lease.commit(f.grant(c),new AbortController().signal)).rejects.toThrow();expect(f.taskSends.map(s=>s.op)).toEqual([2,3]);
   vi.spyOn(Date,'now').mockReturnValue(deadline.wall);expect(()=>lease.assertCurrent()).toThrow();
   expect(f.taskSends.map(s=>s.op)).toEqual([2,3]);
  }finally{await f.session.close();}
 });
});
