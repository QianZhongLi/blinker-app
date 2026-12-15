import {TestBed} from '@angular/core/testing';
import {provideRouter,ActivatedRoute} from '@angular/router';
import {provideIonicAngular,AlertController} from '@ionic/angular/standalone';
import {ProvisionModePage} from './provision-mode.page';
import {NetworkMaintenanceService} from '../../../core/services/network-maintenance.service';
import {NETWORK_MAINTENANCE_ENABLED} from '../../../core/device-v2/ble-direct/network-maintenance-profile';

describe('normal provisioning-mode page actual Angular template',()=>{
  afterEach(()=>TestBed.resetTestingModule());
  async function render(enabled:boolean,state?:'unknown'|'ready'){
    const service={enabled,claimView:vi.fn(()=>Symbol()),leave:vi.fn(async()=>{}),
      current:vi.fn(()=>state?{operationId:'opaque-public-id',target:'ble',state}:undefined),
      start:vi.fn(),query:vi.fn(),queryDirect:vi.fn()};
    await TestBed.configureTestingModule({imports:[ProvisionModePage],providers:[provideRouter([]),provideIonicAngular(),
      {provide:ActivatedRoute,useValue:{snapshot:{paramMap:{get:()=> 'device_11111111-1111-4111-8111-111111111111'}}}},
      {provide:NetworkMaintenanceService,useValue:service},{provide:AlertController,useValue:{create:vi.fn()}}]}).compileComponents();
    const fixture=TestBed.createComponent(ProvisionModePage);fixture.detectChanges();await fixture.whenStable();
    return {fixture,service,el:fixture.nativeElement as HTMLElement};
  }
  it('the ordinary profile token is OFF and the normal page has no dispatch buttons',async()=>{
    const f=await render(false);expect(TestBed.inject(NETWORK_MAINTENANCE_ENABLED)).toBe(false);
    expect(f.el.textContent).toContain('当前版本未开放');expect(f.el.querySelectorAll('button').length).toBe(0);
    expect(f.service.start).not.toHaveBeenCalled();
  });
  it('unknown disables another switch and exposes only explicit original-operation queries',async()=>{
    const f=await render(true,'unknown');
    const buttons=[...f.el.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons.find(b=>b.textContent?.trim()==='切换配网方式')?.disabled).toBe(true);
    expect(buttons.filter(b=>b.textContent?.includes('查询')).length).toBe(2);
    expect(f.el.textContent).not.toMatch(/Direct|bit29|opcode|credential/);
    expect(f.service.start).not.toHaveBeenCalled();expect(f.service.query).not.toHaveBeenCalled();
  });
  it('cached page reentry restores a new lifetime and stale destructor cannot use it',async()=>{
    const f=await render(true,'ready'),first=f.fixture.componentInstance;
    first.ionViewWillLeave();first.ionViewWillEnter();f.fixture.detectChanges();
    expect(f.service.claimView).toHaveBeenCalledTimes(2);expect(f.service.leave).toHaveBeenCalledOnce();
  });
  it('reverse-order alert creation cannot replace the new page alert cleanup owner',async()=>{
    const f=await render(true);let finishA!:(v:unknown)=>void,finishB!:(v:unknown)=>void;
    const create=TestBed.inject(AlertController).create as ReturnType<typeof vi.fn>;
    create.mockImplementationOnce(()=>new Promise(resolve=>{finishA=resolve;})).mockImplementationOnce(()=>new Promise(resolve=>{finishB=resolve;}));
    const alert=()=>({present:vi.fn(async()=>{}),dismiss:vi.fn(async()=>true),onDidDismiss:()=>new Promise(()=>{})});
    const a=alert(),b=alert(),page=f.fixture.componentInstance;
    const first=page.start();page.ionViewWillLeave();page.ionViewWillEnter();
    void page.start();finishB(b);await Promise.resolve();await Promise.resolve();expect(b.present).toHaveBeenCalledOnce();
    finishA(a);await first;expect(a.dismiss).toHaveBeenCalledOnce();
    page.ionViewWillLeave();await Promise.resolve();expect(b.dismiss).toHaveBeenCalledOnce();
    expect(f.service.start).not.toHaveBeenCalled();
  });
});
