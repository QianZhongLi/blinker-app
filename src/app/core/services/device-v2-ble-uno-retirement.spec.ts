import {describe,it,expect,vi} from 'vitest';
import {BehaviorSubject,Subject} from 'rxjs';
import {DeviceV2BleService} from './device-v2-ble.service';
describe('UNO service irreversible visibility retirement',()=>{
 it('UNO recovery kind and explicit coordinator never enter Direct acquisition',async()=>{
  const active=new BehaviorSubject(true),data={auth:{uuid:'owner-a',accessToken:'fixture'},sessionEpoch:1,authDataChanged:new Subject<void>(),deviceDataLoader:new BehaviorSubject(false)};
  const service=new DeviceV2BleService({} as any,{} as any,data as any,{active} as any),credential={state:'pending',unoFirstSetup:true,controllerSecret:new Uint8Array(32).fill(1)};
  vi.spyOn(service as any,'credentialStore').mockReturnValue({load:async()=>credential});
  expect(await service.enrollmentRecoveryKind('ble_fixture')).toBe('uno');expect(credential.controllerSecret.every(v=>v===0)).toBe(true);
  const scan=vi.spyOn(service,'discoverDirect'),page=new AbortController();let check!:()=>void;
  vi.spyOn(service as any,'client').mockImplementation((link:any)=>{expect(Object.keys(link)).toEqual([]);return {coordinateUno:async(_id:any,c:()=>void)=>{check=c;c();return {logicalDeviceId:'ble_fixture',next:'uno-wifi'};}};});
  expect(await service.coordinateUnoEnrollment('ble_fixture',page.signal)).toEqual({logicalDeviceId:'ble_fixture',next:'uno-wifi'});expect(scan).not.toHaveBeenCalled();
  data.sessionEpoch++;expect(()=>check()).toThrow();
 });
 it('background then foreground while client waits cannot revive captured operation',async()=>{
  const active=new BehaviorSubject(true),data={auth:{uuid:'owner-a',accessToken:'fixture'},sessionEpoch:1,authDataChanged:new Subject<void>(),deviceDataLoader:new BehaviorSubject(false)};
  const service=new DeviceV2BleService({} as any,{} as any,data as any,{active} as any);
  let release!:()=>void,check!:()=>void;
  const gate=new Promise<void>(r=>release=r),commit=vi.fn();
  vi.spyOn(service as any,'client').mockReturnValue({enrollUno:async(_t:any,_o:any,c:()=>void)=>{check=c;await gate;c();commit();return {logicalDeviceId:'ble_fixture',next:'uno-wifi'};}});
  const result=service.enrollUno({} as any,{displayName:'test'},()=>{},new AbortController().signal);
  const rejected=expect(result).rejects.toThrow('UNO_OWNER_RETIRED');
  expect(check).toBeTypeOf('function');active.next(false);active.next(true);release();await rejected;
  expect(commit).not.toHaveBeenCalled();expect((service as any).appActive).toBe(true);
 });
});
