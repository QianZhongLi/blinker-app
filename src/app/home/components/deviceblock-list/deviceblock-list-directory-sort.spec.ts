import '@angular/compiler';
import {BehaviorSubject,Subject,of} from 'rxjs';
import {DataService} from 'src/app/core/services/data.service';
import {UserService} from 'src/app/core/services/user.service';
import {API} from 'src/app/configs/api.config';
import {describe,it,expect,vi} from 'vitest';
import Sortable from 'sortablejs';
import {DeviceblockListComponent} from './deviceblock-list';
import ts from 'typescript';
import {execFileSync} from 'node:child_process';

const raw=['cloudA','bleA','C','D'],display=['cloudA','C','D'];
function fixture(persistent=false){
 const save=vi.fn(),data:any={device:{list:raw.slice(),dict:Object.fromEntries(raw.map(id=>[id,{id}]))},auth:{uuid:'owner'},
 userDataLoader:new Subject(),deviceDataLoader:new Subject(),deviceDirectoryChanged:new Subject(),registrationDisplayIds:(ids:string[])=>ids.filter(id=>id!=='bleA')};
 data.saveDeviceOrder=(order:string[])=>{data.device.list=order;};
 const actual=new DataService(),devices=raw.map(logicalDeviceId=>({logicalDeviceId,name:logicalDeviceId,deviceType:'test',cloudEnabled:true,state:'active'}));
 const auth={uuid:'owner',accessToken:'test-access',refreshToken:'test-refresh',tokenType:'bearer'};
 const http={post:vi.fn((_url,body)=>{save(body);return of({message:1000});}),get:(url:string)=>of(url===API.AUTH.ME?{data:{id:'owner'}}:url===API.DEVICE_V2.LIST?{data:{devices}}:url===API.DEVICE_V2.RECEIVED_SHARES?{data:{devices:[]}}:{data:{revision:0,order:[],rooms:{}}})};
 if(persistent){localStorage.clear();actual.auth=auth;actual.loadGatewayData({id:'owner'} as any,devices as any);actual.registrationDisplayIds=(ids)=>ids.filter(id=>id!=='bleA');}
 const usedData=persistent?actual:data,user=new UserService(http as any,usedData,{hideLoading:async()=>{}} as any);
 const list:any=new DeviceblockListComponent(persistent?user:{saveUserConfig:save} as any,{} as any,{create:async()=>({present:async()=>{}})} as any,{events:new Subject(),url:'/home/device'} as any,usedData,
 {isOnline:()=>false,appActive:new BehaviorSubject(false)} as any,{markForCheck(){}} as any,{onDestroy(){return ()=>{};}} as any);
 if(['1','a694d18'].includes(process.env['ROW13_SORT_COUNTERFACTUAL']??'')){
  const commit=process.env['ROW13_SORT_COUNTERFACTUAL']==='1'?'14f8323':'a694d18';
  const text=execFileSync('git',['show',commit+':src/app/home/components/deviceblock-list/deviceblock-list.ts'],{encoding:'utf8'});
  const tree=ts.createSourceFile('old.ts',text,ts.ScriptTarget.Latest,true),cls=tree.statements.find(n=>ts.isClassDeclaration(n)) as ts.ClassDeclaration;
  const prop=cls.members.find(n=>ts.isPropertyDeclaration(n)&&n.name.getText(tree)==='sortableOptions') as ts.PropertyDeclaration;
  const expression=ts.createPrinter().printNode(ts.EmitHint.Expression,prop.initializer!,tree);
  const code=ts.transpileModule('(function(){return '+expression+';})',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  list.sortableOptions=eval(code).call(list);
 }
 const container=document.createElement('div');container.appendChild(document.createComment('for-start'));
 for(const id of display){const el=document.createElement('div');el.className='deviceblock';el.dataset['id']=id;container.appendChild(el);}
 const end=document.createComment('for-end');container.appendChild(end);
 const footer=document.createElement('div');footer.className='device-count';container.appendChild(footer);document.body.appendChild(container);
 const originalNodes=Array.from(container.childNodes);
 list.sortbox={nativeElement:container};list.sortable=Sortable.create(container,list.sortableOptions);
 const move=(order:string[])=>{for(const id of order)container.insertBefore(container.querySelector('[data-id="'+id+'"]')!,end);};
 return {list,data:usedData,save,user,auth,actual,originalNodes,container,move,render(){move(list.deviceDataList);},dispose(){list.sortable.destroy();container.remove();}};
}
describe('R19 directory folded Sortable actual callbacks',()=>{
 it('persists actual drag through real DataService/UserService and survives fresh catalog plus inventory refresh',async()=>{
  const x=fixture(true);try{
   x.list.sortableOptions.onChoose();x.move(['cloudA','D','C']);x.list.sortableOptions.onEnd({});await Promise.resolve();
   expect(x.save).toHaveBeenCalledOnce();
   await x.user.getAllInfo();
   const fresh=new DataService();fresh.auth=x.auth;(fresh as any).restoreDeviceCatalog();
   expect(fresh.device.list).toEqual(['cloudA','bleA','D','C']);
   fresh.auth={...x.auth,uuid:'different-owner'};fresh.device={list:[],dict:{}};(fresh as any).restoreDeviceCatalog();
   expect(fresh.device.list).toEqual([]);
  }finally{x.dispose();}
 });
 it('real DataService refuses duplicate/foreign/missing-cache orders and storage failure without changing live order',()=>{
  const x=fixture(true);try{
   for(const invalid of [['cloudA','bleA','C','C'],['cloudA','bleA','C','foreign']])expect(()=>x.actual.saveDeviceOrder(invalid)).toThrow();
   expect(x.actual.device.list).toEqual(raw);
   const write=vi.spyOn(localStorage,'setItem').mockImplementation(()=>{throw new Error('synthetic quota');});
   try{expect(()=>x.actual.saveDeviceOrder(['D','C','bleA','cloudA'])).toThrow('DEVICE_ORDER_STORAGE_UNAVAILABLE');expect(x.actual.device.list).toEqual(raw);}finally{write.mockRestore();}
   expect(()=>x.actual.saveDeviceOrder(['D','C','bleA','cloudA'])).toThrow('DEVICE_ORDER_STORAGE_UNAVAILABLE');
  }finally{x.dispose();}
 });
 it('saves D before C by stable ID even when old/new event indices are both2',()=>{
  const x=fixture();try{x.list.sortableOptions.onChoose();x.list.sortableOptions.onStart();
   x.move(['cloudA','D','C']);
   x.list.sortableOptions.onEnd({oldIndex:2,newIndex:2,item:x.list.sortbox.nativeElement.querySelector('[data-id="D"]')});
   expect(x.save).toHaveBeenCalledExactlyOnceWith({deviceList:['cloudA','bleA','D','C']});expect(x.data.device.list).toEqual(['cloudA','bleA','D','C']);expect(x.list.sortable.toArray()).toEqual(display);
   expect(Array.from(x.container.childNodes)).toEqual(x.originalNodes);
  }finally{x.dispose();}
 });
 it('does not save an unchanged stable order even if numeric indices differ',()=>{
  const x=fixture();try{x.list.sortableOptions.onChoose();x.list.sortableOptions.onEnd({oldIndex:2,newIndex:3,item:x.list.sortbox.nativeElement.querySelector('[data-id="D"]')});expect(x.save).not.toHaveBeenCalled();expect(x.data.device.list).toEqual(raw);expect(Array.from(x.container.childNodes)).toEqual(x.originalNodes);}finally{x.dispose();}
 });
 it('cancelled choose restores state without saving or dropping the hidden registration',async()=>{
  const x=fixture();try{x.list.sortableOptions.onChoose();x.move(['D','cloudA','C']);x.list.sortableOptions.onUnchoose();await Promise.resolve();expect(x.save).not.toHaveBeenCalled();expect(x.list.deviceDataList).toEqual(display);expect(x.data.device.list).toEqual(raw);expect(Array.from(x.container.childNodes)).toEqual(x.originalNodes);}finally{x.dispose();}
 });
 it('keeps footer and Angular anchors stable across two consecutive actual drag/save cycles',()=>{
  const x=fixture();try{
   for(const order of [['cloudA','D','C'],display]){
    const before=Array.from(x.container.childNodes);x.list.sortableOptions.onChoose();x.list.sortableOptions.onStart();x.move(order);
    x.list.sortableOptions.onEnd({oldIndex:2,newIndex:2,item:x.container.querySelector('[data-id="D"]')});
    expect(Array.from(x.container.childNodes)).toEqual(before);x.render();
   }
   expect(x.save).toHaveBeenCalledTimes(2);expect(x.data.device.list).toEqual(raw);expect(x.container.lastChild).toBe(x.originalNodes.at(-1));
  }finally{x.dispose();}
 });
});
