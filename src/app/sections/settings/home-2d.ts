import { ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, ViewChild } from '@angular/core';
import { Router } from '@angular/router';
import { DataService } from 'src/app/core/services/data.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { ImageService } from 'src/app/core/services/image.service';
import { NoticeService } from 'src/app/core/services/notice.service';
import { SpatialAssetStoreService } from 'src/app/core/services/spatial-asset-store.service';
import { SpatialHomeService } from 'src/app/core/services/spatial-home.service';
import { ViewService } from 'src/app/core/services/view.service';
import { ImageList } from 'src/app/configs/app.config';

interface PlaneDevicePlacement {
  deviceId: string;
  x: number;
  y: number;
  scale: number;
  updatedAt: number;
}

interface StoredPlaneDeviceLayout {
  id: string;
  v: 1;
  placements: PlaneDevicePlacement[];
  updatedAt: number;
}

@Component({
  selector: 'home-2d',
  templateUrl: './home-2d.html',
  styleUrls: ['./home-2d.scss']
})
export class Home2dPage implements OnDestroy {
  @ViewChild('planeCanvas', { read: ElementRef }) planeCanvas: ElementRef<HTMLDivElement>;

  editUnlocked = false;
  selectedDeviceId = '';
  private placements: { [deviceId: string]: PlaneDevicePlacement } = {};
  private dataSubscription: any;
  private deviceSubscriptions: any[] = [];
  private switchPending = new Map<string, { target: 'on' | 'off'; expiresAt: number }>();
  private dragCleanup: (() => void) | null = null;

  constructor(
    public viewService: ViewService,
    private router: Router,
    private dataService: DataService,
    private deviceService: DeviceService,
    private imageService: ImageService,
    private noticeService: NoticeService,
    private spatialAssetStore: SpatialAssetStoreService,
    private spatialHomeService: SpatialHomeService,
    private zone: NgZone,
    private cd: ChangeDetectorRef
  ) { }

  async ngOnInit() {
    await Promise.all([
      this.viewService.restoreHome2dBackground(),
      this.restoreLayout()
    ]);
    this.bindDeviceSubjects();
    this.dataSubscription = this.dataService.userDataLoader.subscribe(loaded => {
      if (!loaded) return;
      this.bindDeviceSubjects();
      this.cd.detectChanges();
    });
  }

  ngOnDestroy() {
    this.dragCleanup?.();
    this.dataSubscription?.unsubscribe?.();
    this.deviceSubscriptions.forEach(item => item?.unsubscribe?.());
    this.deviceSubscriptions = [];
    void this.persistLayout();
  }

  get backgroundStyle() {
    const background = this.viewService.getHome2dBackground();
    if (!background.img) return { 'background-image': 'none' };
    return {
      'background-image': `url("${background.img}")`,
      'background-size': background.isFull ? 'cover' : 'contain',
      'background-position': 'center',
      'background-repeat': 'no-repeat'
    };
  }

  get placedDeviceIds(): string[] {
    return this.deviceIds.filter(id => !!this.placements[id]);
  }

  get unplacedDeviceIds(): string[] {
    return this.deviceIds.filter(id => !this.placements[id]);
  }

  get selectedPlacement(): PlaneDevicePlacement | null {
    return this.placements[this.selectedDeviceId] || null;
  }

  get selectedDeviceName(): string {
    return this.getDeviceName(this.selectedDeviceId);
  }

  private get deviceIds(): string[] {
    const ids = Array.isArray(this.dataService.device?.list) ? this.dataService.device.list : [];
    return ids.filter(id => !!this.dataService.device?.dict?.[id]);
  }

  captureFrom3d() {
    const active = this.spatialHomeService.active;
    this.router.navigate(['/floorplan-3d'], {
      queryParams: {
        capturePlane: 1,
        view: 'top',
        return: '/home-2d',
        home: active.homeId,
        room: active.roomId
      }
    });
  }

  async importPlaneImage(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input?.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await this.spatialAssetStore.prepareImageFile(file);
      const saved = await this.viewService.setHome2dBackground({
        img: dataUrl,
        isFull: true,
        name: file.name
      });
      if (!saved) throw new Error('本机存储空间不足，图片未保存');
      this.noticeService.showToast('平面图片已保存');
      this.cd.detectChanges();
    } catch (error) {
      this.noticeService.showToast(error instanceof Error ? error.message : '本地图片导入失败');
    } finally {
      input.value = '';
    }
  }

  toggleEditLock() {
    this.editUnlocked = !this.editUnlocked;
    if (!this.editUnlocked) {
      this.selectedDeviceId = '';
      void this.persistLayout();
    }
  }

  getPlacementStyle(deviceId: string) {
    const placement = this.placements[deviceId];
    return placement ? {
      left: `${placement.x}%`,
      top: `${placement.y}%`,
      transform: `translate(-50%, -50%) scale(${placement.scale})`
    } : {};
  }

  getDeviceName(deviceId: string): string {
    return this.dataService.device?.dict?.[deviceId]?.config?.customName || deviceId;
  }

  getDeviceIconUrl(deviceId: string): string {
    const filename = String(this.dataService.device?.dict?.[deviceId]?.config?.image || 'unknown');
    if (/^https?:\/\//i.test(filename)) return filename;
    const normalized = filename.replace(/\.png$/i, '');
    if (ImageList.indexOf(normalized) >= 0) return `assets/img/devices/icon/${normalized}.png`;
    if (this.imageService.deviceIconList.indexOf(normalized) >= 0) {
      return this.imageService.deviceIconDict[normalized];
    }
    return 'assets/img/devices/icon/unknown.png';
  }

  isDeviceOn(deviceId: string): boolean {
    const device = this.dataService.device?.dict?.[deviceId];
    return this.deviceService.getDeviceSwitchValue(device) === 'on';
  }

  hasDeviceSwitch(deviceId: string): boolean {
    return this.deviceService.hasDeviceSwitch(this.dataService.device?.dict?.[deviceId]);
  }

  isDeviceAvailable(deviceId: string): boolean {
    const device = this.dataService.device?.dict?.[deviceId];
    return device?.config?.mode === 'ble'
      ? this.deviceService.islocalDevice(device)
      : this.deviceService.isDeviceAvailable(device);
  }

  isSwitchWaiting(deviceId: string): boolean {
    const pending = this.switchPending.get(deviceId);
    if (!pending) return false;
    if (Date.now() <= pending.expiresAt) return true;
    this.switchPending.delete(deviceId);
    return false;
  }

  openPlacedDevice(deviceId: string) {
    if (this.editUnlocked) {
      this.selectedDeviceId = deviceId;
      return;
    }
    this.router.navigate(['/device', deviceId]);
  }

  tapSwitch(event: Event, deviceId: string) {
    event.stopPropagation();
    if (this.editUnlocked || this.isSwitchWaiting(deviceId)) return;
    const device = this.dataService.device?.dict?.[deviceId];
    if (!device || device.config?.mode !== 'mqtt') return;
    const current = this.deviceService.getDeviceSwitchValue(device) || 'off';
    if (current !== 'on' && current !== 'off') return;
    const target = current === 'on' ? 'off' : 'on';
    this.switchPending.set(deviceId, { target, expiresAt: Date.now() + 10000 });
    this.deviceService.pubMessage(device, JSON.stringify({ switch: target }));
  }

  beginPlacedDrag(event: PointerEvent, deviceId: string) {
    if (!this.editUnlocked) return;
    event.preventDefault();
    event.stopPropagation();
    this.selectedDeviceId = deviceId;
    this.startPointerDrag(event, deviceId);
  }

  onUnplacedDeviceClick(deviceId: string) {
    if (!this.editUnlocked) {
      this.router.navigate(['/device', deviceId]);
      return;
    }
    this.addPlacement(deviceId, 50, 50);
  }

  onUnplacedDeviceDragStart(event: DragEvent, deviceId: string) {
    if (!this.editUnlocked || !event.dataTransfer) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/blinker-device-id', deviceId);
  }

  beginUnplacedTouchDrag(event: PointerEvent, deviceId: string) {
    if (!this.editUnlocked || event.pointerType === 'mouse') return;
    event.preventDefault();
    event.stopPropagation();
    const ghost = document.createElement('div');
    ghost.className = 'plane-device-drag-ghost';
    ghost.textContent = this.getDeviceName(deviceId);
    Object.assign(ghost.style, {
      maxWidth: '140px',
      padding: '7px 10px',
      position: 'fixed',
      zIndex: '10000',
      border: '1px solid #389bee',
      borderRadius: '6px',
      color: '#287fbd',
      background: 'rgba(255,255,255,0.96)',
      boxShadow: '0 3px 10px rgba(38,62,78,0.18)',
      fontSize: '11px',
      pointerEvents: 'none'
    });
    document.body.appendChild(ghost);
    const move = (next: PointerEvent) => {
      ghost.style.left = `${next.clientX + 12}px`;
      ghost.style.top = `${next.clientY + 12}px`;
    };
    const finish = (next: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      ghost.remove();
      const point = this.toPlanePercent(next.clientX, next.clientY);
      if (point) this.addPlacement(deviceId, point.x, point.y);
    };
    move(event);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  allowDrop(event: DragEvent) {
    if (!this.editUnlocked) return;
    event.preventDefault();
  }

  dropDevice(event: DragEvent) {
    if (!this.editUnlocked) return;
    event.preventDefault();
    const deviceId = String(event.dataTransfer?.getData('text/blinker-device-id') || '');
    const point = this.toPlanePercent(event.clientX, event.clientY);
    if (deviceId && point) this.addPlacement(deviceId, point.x, point.y);
  }

  scaleSelected(delta: number) {
    const placement = this.selectedPlacement;
    if (!placement) return;
    placement.scale = Math.max(0.6, Math.min(1.8, Math.round((placement.scale + delta) * 10) / 10));
    placement.updatedAt = Date.now();
    void this.persistLayout();
  }

  removeSelected() {
    if (!this.selectedDeviceId) return;
    delete this.placements[this.selectedDeviceId];
    this.selectedDeviceId = '';
    void this.persistLayout();
  }

  private startPointerDrag(event: PointerEvent, deviceId: string) {
    this.dragCleanup?.();
    const move = (next: PointerEvent) => {
      const point = this.toPlanePercent(next.clientX, next.clientY);
      const placement = this.placements[deviceId];
      if (!point || !placement) return;
      placement.x = point.x;
      placement.y = point.y;
      placement.updatedAt = Date.now();
      this.zone.run(() => this.cd.detectChanges());
    };
    const finish = () => {
      this.dragCleanup?.();
      void this.persistLayout();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    this.dragCleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      this.dragCleanup = null;
    };
  }

  private toPlanePercent(clientX: number, clientY: number): { x: number; y: number } | null {
    const rect = this.planeCanvas?.nativeElement?.getBoundingClientRect();
    if (!rect || clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
    return {
      x: Math.max(4, Math.min(96, (clientX - rect.left) / Math.max(1, rect.width) * 100)),
      y: Math.max(6, Math.min(94, (clientY - rect.top) / Math.max(1, rect.height) * 100))
    };
  }

  private addPlacement(deviceId: string, x: number, y: number) {
    if (!deviceId || this.placements[deviceId]) return;
    this.placements[deviceId] = { deviceId, x, y, scale: 1, updatedAt: Date.now() };
    this.spatialHomeService.assignDevice(deviceId);
    this.selectedDeviceId = deviceId;
    void this.persistLayout();
  }

  private get layoutStorageId(): string {
    return `${this.spatialHomeService.getStorageIds().devices}-plane`;
  }

  private async restoreLayout() {
    try {
      const stored = await this.spatialAssetStore.readRecord<StoredPlaneDeviceLayout>(this.layoutStorageId);
      if (stored?.v !== 1 || !Array.isArray(stored.placements)) return;
      stored.placements.forEach(item => {
        const id = String(item?.deviceId || '');
        if (!id || !Number.isFinite(Number(item.x)) || !Number.isFinite(Number(item.y))) return;
        this.placements[id] = {
          deviceId: id,
          x: Math.max(4, Math.min(96, Number(item.x))),
          y: Math.max(6, Math.min(94, Number(item.y))),
          scale: Math.max(0.6, Math.min(1.8, Number(item.scale) || 1)),
          updatedAt: Number(item.updatedAt) || Date.now()
        };
      });
    } catch (_error) { }
  }

  private persistLayout(): Promise<void> {
    return this.spatialAssetStore.writeRecord<StoredPlaneDeviceLayout>({
      id: this.layoutStorageId,
      v: 1,
      placements: Object.keys(this.placements).map(id => ({ ...this.placements[id] })),
      updatedAt: Date.now()
    });
  }

  private bindDeviceSubjects() {
    this.deviceSubscriptions.forEach(item => item?.unsubscribe?.());
    this.deviceSubscriptions = [];
    this.deviceIds.forEach(deviceId => {
      const device = this.dataService.device?.dict?.[deviceId];
      if (!device?.subject?.subscribe) return;
      this.deviceSubscriptions.push(device.subject.subscribe(() => {
        this.zone.run(() => {
          const pending = this.switchPending.get(deviceId);
          if (pending && this.deviceService.getDeviceSwitchValue(device) === pending.target) {
            this.switchPending.delete(deviceId);
          }
          this.cd.detectChanges();
        });
      }));
    });
  }
}
