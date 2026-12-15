import '@angular/compiler';
import {describe,it,expect,vi} from 'vitest';
import {DeviceV2BleService} from './device-v2-ble.service';
vi.mock('./data.service',()=>({DataService:class{}}));
vi.mock('./device-v2-manifest-cache.service',()=>({DeviceV2ManifestCache:class{}}));
vi.mock('./app-visibility.service',()=>({AppVisibilityService:class{}}));
function fixture(){
 const source:any=Object.create(DeviceV2BleService.prototype);
 const abort=new AbortController(),context={authority:'http://synthetic.invalid',accountId:'synthetic',sessionEpoch:1};
 const session={state:'ready'},lease={assertCurrent:vi.fn(),prepare:vi.fn(async()=>new Uint8Array(1)),commit:vi.fn(async()=>({state:'admin-client-verified'}))};
 const client={captureAdminTaskPrivateLease:vi.fn(()=>lease)};
 Object.assign(source,{admittedTypedTasks:true,appActive:true,generation:1,data:{auth:{uuid:'synthetic'},sessionEpoch:1},
  taskClients:new WeakMap([[session,client]]),active:{context,logicalDeviceId:'synthetic',session,admission:{signal:abort.signal,assertActive:vi.fn()}}});
 return {source,session,lease,client,abort};
}
describe('actual DeviceV2BleService typed lease capture boundary',()=>{
 it('default-off returns before touching current account/session/client ports',()=>{
  const source:any=Object.create(DeviceV2BleService.prototype);source.admittedTypedTasks=false;
  Object.defineProperty(source,'active',{get(){throw Error('must not read');}});
  expect(source.captureAdminTaskPrivateLease('synthetic')).toBeUndefined();
 });
 it('captures only the same ready normal session and returns a narrow lease',()=>{
  const f=fixture();expect(f.source.captureAdminTaskPrivateLease('other')).toBeUndefined();
  const out=f.source.captureAdminTaskPrivateLease('synthetic');out.assertCurrent();expect(f.lease.assertCurrent).toHaveBeenCalledOnce();
  expect(Object.keys(out).sort()).toEqual(['assertCurrent','commit','prepare']);expect(f.client.captureAdminTaskPrivateLease).toHaveBeenCalledOnce();
 });
 for(const what of ['account','session','generation','permit','visibility','flag'])it(`retires captured lease on ${what}`,()=>{
  const f=fixture(),out=f.source.captureAdminTaskPrivateLease('synthetic');
  if(what==='account')f.source.data.sessionEpoch++;
  if(what==='session')f.source.active={...f.source.active};
  if(what==='generation')f.source.generation++;
  if(what==='permit')f.abort.abort();
  if(what==='visibility')f.source.appActive=false;
  if(what==='flag')f.source.admittedTypedTasks=false;
  expect(()=>out.assertCurrent()).toThrow();expect(f.lease.assertCurrent).not.toHaveBeenCalled();
 });
 it('rejects late returned material after account epoch changes',async()=>{
  const f=fixture();let finish!:(v:Uint8Array)=>void;f.lease.prepare.mockImplementation(()=>new Promise(r=>{finish=r;}));
  const out=f.source.captureAdminTaskPrivateLease('synthetic');const pending=out.prepare({},new AbortController().signal,{});
  f.source.data.sessionEpoch++;finish(new Uint8Array(1));await expect(pending).rejects.toThrow();
  expect(f.lease.prepare).toHaveBeenCalledOnce();
 });
});
