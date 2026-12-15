import {describe,it,expect,vi} from 'vitest';
import {base64UrlEncode} from '../base64url';
import {snapshotUnoCompletion,UnoCompletion} from './uno-completion';
import {HttpBleEnrollmentApi} from './api';
import {of} from 'rxjs';
import {BleDirectClient} from './client';
const b=(n:number,v=1)=>new Uint8Array(n).fill(v);
export const completionFixture=():UnoCompletion=>({type:'uno-wifi-admin-device-proof-v1',deviceProofVerified:true,deviceInstanceId:base64UrlEncode(b(16)),setupSessionId:base64UrlEncode(b(16,2)),setupSessionLocator:base64UrlEncode(b(8,3)),noiseTranscriptHash:base64UrlEncode(b(32,4)),controllerId:base64UrlEncode(b(16,5)),accessEpoch:7,credentialVersion:1,permissions:15,clientNonce:base64UrlEncode(b(16,6)),deviceNonce:base64UrlEncode(b(16,7)),purpose:1,deviceProof:base64UrlEncode(b(32,8))});
describe('UNO completion exact HTTP assertion',()=>{
 it.each(['success','lost','wrong-root','wrong-account','abort'])('explicit reopened client HTTP coordination %s has no bearer/proof/reinstall',async mode=>{
  let persisted:any={source:'enrollment',state:'pending',unoFirstSetup:true,logicalDeviceId:'ble_'+base64UrlEncode(b(16)),deviceInstanceId:b(16),controllerId:b(16,5),accessEpoch:7,credentialVersion:1,permissions:15,controllerSecret:b(32,9),intentId:b(16,10),commitId:b(16,11),receipt:b(32,12),unoCompletion:completionFixture()};
  const before=structuredClone(persisted),abort=new AbortController();let late!:(r:any)=>void;
  const store={load:vi.fn(async()=>mode==='wrong-account'?undefined:structuredClone(persisted)),save:vi.fn(async(v:any)=>{persisted=structuredClone(v);}),captureScope:()=>()=>{}};
  Object.assign(store,{activateUno:async(value:any,check:()=>void)=>{check();await store.save({...value,state:'active'});}});
  const api={issue:vi.fn(),cancel:vi.fn(),commit:vi.fn(async(..._args:any[])=>{
    if(mode==='lost')throw Error('lost-response');if(mode==='abort')return await new Promise(r=>late=r);
    return {logicalDeviceId:before.logicalDeviceId,accessEpoch:mode==='wrong-root'?8:7,controllerId:b(16,5),presenceKeyVersion:1,state:'active',replayed:true};
  })};
  const link=new Proxy({},{get(){throw Error('HTTP_COORDINATION_TOUCHED_BEARER');}});
  const client=new BleDirectClient(link as any,api as any,store as any);
  const request=client.coordinateUno(before.logicalDeviceId,()=>{},abort.signal);
  if(mode==='abort'){const rejected=expect(request).rejects.toThrow('UNO_COORDINATION_UNKNOWN');for(let i=0;i<15;i++)await Promise.resolve();abort.abort();await rejected;late({});await Promise.resolve();}
  else if(mode==='success')await expect(request).resolves.toEqual({logicalDeviceId:before.logicalDeviceId,next:'uno-wifi'});
  else await expect(request).rejects.toThrow();
  expect(api.issue).not.toHaveBeenCalled();expect(api.cancel).not.toHaveBeenCalled();
  expect(api.commit).toHaveBeenCalledTimes(mode==='wrong-account'?0:1);
  if(mode!=='wrong-account')expect(api.commit.mock.calls[0]).toEqual([before.intentId,before.commitId,before.receipt,before.unoCompletion]);
  expect(persisted.state).toBe(mode==='success'?'active':'pending');
  expect(persisted.unoCompletion).toEqual(before.unoCompletion);expect(persisted.receipt).toEqual(before.receipt);
  if(mode==='lost'){
    api.commit.mockImplementation(async()=>({logicalDeviceId:before.logicalDeviceId,accessEpoch:7,controllerId:b(16,5),presenceKeyVersion:1,state:'active',replayed:true}));
    await new BleDirectClient(link as any,api as any,store as any).coordinateUno(before.logicalDeviceId,()=>{},new AbortController().signal);
    expect(api.commit.mock.calls[1]).toEqual(api.commit.mock.calls[0]);expect(persisted.state).toBe('active');
  }
 });
 it('snapshots exact primitive fields; rejects accessors/unknown/malformed',()=>{
  const raw=completionFixture(),copy=snapshotUnoCompletion(raw);raw.deviceProofVerified=false as any;expect(copy.deviceProofVerified).toBe(true);expect(Object.isFrozen(copy)).toBe(true);
  for(const delta of [{method2Confirmed:true},{permissions:4},{credentialVersion:2},{purpose:0},{setupSessionId:'AA'},{deviceInstanceId:base64UrlEncode(new Uint8Array(16))}])expect(()=>snapshotUnoCompletion({...completionFixture(),...delta} as any)).toThrow();
  let calls=0;expect(()=>snapshotUnoCompletion(Object.defineProperty(completionFixture(),'purpose',{get(){calls++;return 1;}}))).toThrow();expect(calls).toBe(0);
 });
 it('actual Http API sends UNO without any Method2 field; old branch unchanged',async()=>{
  const post=vi.fn(()=>of({status:200,data:{logicalDeviceId:'ble_'+ 'A'.repeat(22),accessEpoch:7,presenceKeyVersion:1,controllerId:base64UrlEncode(b(16)),state:'active',replayed:false}}));
  const api=new HttpBleEnrollmentApi({post} as any);
  await api.commit(b(16),b(16,2),b(32),completionFixture());expect(Object.keys(post.mock.calls[0]![1] as any).sort()).toEqual(['commitId','completion','receipt']);
  await api.commit(b(16),b(16,2),b(32));expect((post.mock.calls[1]![1] as any).method2Confirmed).toBe(true);
  await expect(api.commit(b(16),b(16,2),b(32),null as any)).rejects.toThrow();expect(post).toHaveBeenCalledTimes(2);
 });
});
