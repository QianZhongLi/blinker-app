import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { AlertController, NavController, ToastController } from '@ionic/angular/standalone';
import { BleDevice, WiFiProv } from 'capacitor-wifiprov';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeviceUiPort } from '../../core/device-v2/device-ui.port';
import { DataService } from '../../core/services/data.service';
import { DeviceV2ManagementService } from '../../core/services/device-v2-management.service';
import { UserService } from '../../core/services/user.service';
import { Esp32ProvisionPage } from './esp32-provision.page';

vi.mock('capacitor-wifiprov', () => ({ WiFiProv: {
  startBleScan: vi.fn(), selectDevice: vi.fn(), connect: vi.fn(), provision: vi.fn(),
} }));

describe('Esp32ProvisionPage scan row identity rendering', () => {
  let fixture: ComponentFixture<Esp32ProvisionPage>;
  const id = '02:00:00:00:00:21';
  const serviceUuid = '5f6d0001-3f5b-4e4f-9f4d-626c696e6b32';

  beforeEach(async () => {
    vi.clearAllMocks();
    // Render the production template/styles; do not enter native/storage lifecycle.
    vi.spyOn(Esp32ProvisionPage.prototype, 'ngOnInit').mockResolvedValue();
    vi.spyOn(Esp32ProvisionPage.prototype, 'ngOnDestroy').mockImplementation(() => {});
    await TestBed.configureTestingModule({
      imports: [Esp32ProvisionPage],
      providers: [
        { provide: ToastController, useValue: {} },
        { provide: DeviceV2ManagementService, useValue: {} },
        { provide: UserService, useValue: {} },
        { provide: DataService, useValue: {} },
        { provide: DeviceUiPort, useValue: {} },
        { provide: ActivatedRoute, useValue: {} },
        { provide: NavController, useValue: {} },
        { provide: AlertController, useValue: {} },
      ],
    }).overrideComponent(Esp32ProvisionPage, {
      // Ionic page chrome is outside this row-only DOM test; keep the real template.
      set: { imports: [FormsModule], schemas: [CUSTOM_ELEMENTS_SCHEMA] },
    }).compileComponents();
    fixture = TestBed.createComponent(Esp32ProvisionPage);
  });

  afterEach(() => {
    fixture?.destroy();
    expect(WiFiProv.startBleScan).not.toHaveBeenCalled();
    expect(WiFiProv.selectDevice).not.toHaveBeenCalled();
    expect(WiFiProv.connect).not.toHaveBeenCalled();
    expect(WiFiProv.provision).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  function render(device: BleDevice): HTMLButtonElement {
    fixture.componentInstance.devices = [device];
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('.device-row');
  }

  it('shows the original device ID independently of an advertised service UUID', () => {
    const row = render({ id, name: 'BLINKER_', transport: 'ble', serviceUuid });
    expect(row.querySelector('.device-id')?.textContent).toBe(`设备 ID：${id}`);
    expect(row.querySelector('.device-service')?.textContent).toBe(`服务 UUID：${serviceUuid}`);
    expect(row.querySelector('strong')?.textContent).toBe('BLINKER_');
  });

  it.each([undefined, ''])('keeps the device ID when service UUID is %s', (service) => {
    const row = render({ id, name: 'BLINKER_', transport: 'ble', serviceUuid: service });
    expect(row.querySelector('.device-id')?.textContent).toBe(`设备 ID：${id}`);
    expect(row.querySelector('.device-service')).toBeNull();
  });

  it('passes the original row object to the unchanged selection handler', () => {
    const device: BleDevice = { id, name: 'BLINKER_', transport: 'ble', serviceUuid };
    const select = vi.spyOn(fixture.componentInstance, 'selectBleDevice').mockResolvedValue();
    render(device).click();
    expect(select).toHaveBeenCalledExactlyOnceWith(device);
    expect(select.mock.calls[0][0]).toBe(device);
  });

  it('keeps the existing connecting guard on row selection', () => {
    const select = vi.spyOn(fixture.componentInstance, 'selectBleDevice').mockResolvedValue();
    fixture.componentInstance.phase = 'connecting';
    const row = render({ id, name: 'BLINKER_', transport: 'ble', serviceUuid });
    expect(row.disabled).toBe(true);
    row.click();
    expect(select).not.toHaveBeenCalled();
  });

  it('preserves long identifiers and applies shrink/wrap rules instead of clipping', () => {
    const longId = `opaque-device-${'a'.repeat(96)}`;
    const row = render({ id: longId, name: 'BLINKER_', transport: 'ble', serviceUuid });
    const copy = row.querySelector<HTMLElement>('.device-copy')!;
    expect(row.querySelector('.device-id')?.textContent).toBe(`设备 ID：${longId}`);
    expect(row.querySelector('.device-service')?.textContent).toBe(`服务 UUID：${serviceUuid}`);
    // JSDOM has no layout engine: assert the actual compiled CSS contract, not fake pixel bounds.
    expect(getComputedStyle(row).boxSizing).toBe('border-box');
    expect(getComputedStyle(copy).minWidth).toBe('0px');
    for (const field of row.querySelectorAll<HTMLElement>('.device-id, .device-service')) {
      const style = getComputedStyle(field);
      expect(style.whiteSpace).toBe('normal');
      expect(style.overflowWrap).toBe('anywhere');
      expect(style.wordBreak).toBe('break-word');
      expect(style.display).not.toBe('none');
      expect(style.textOverflow).not.toBe('ellipsis');
    }
  });
});
