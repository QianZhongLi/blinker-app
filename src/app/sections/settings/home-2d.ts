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
  @ViewChild('planeViewport', { read: ElementRef }) planeViewport: ElementRef<HTMLDivElement>;
  @ViewChild('backgroundColorInput', { read: ElementRef }) backgroundColorInput: ElementRef<HTMLInputElement>;

  editUnlocked = false;
  selectedDeviceId = '';
  planeZoom = 1;
  planePanX = 0;
  planePanY = 0;
  private placements: { [deviceId: string]: PlaneDevicePlacement } = {};
  private dataSubscription: any;
  private deviceSubscriptions: any[] = [];
  private switchPending = new Map<string, { target: 'on' | 'off'; expiresAt: number }>();
  private dragCleanup: (() => void) | null = null;
  private planePointers = new Map<number, { x: number; y: number }>();
  private gestureStartPan = { x: 0, y: 0 };
  private gestureStartPoint = { x: 0, y: 0 };
  private pinchStartDistance = 0;
  private pinchStartZoom = 1;
  private pinchAnchor = { x: 0, y: 0 };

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

  get planeViewportStyle() {
    const background = this.viewService.getHome2dBackground();
    return {
      'background-image': background.img ? `url("${background.img}")` : 'none',
      'background-size': 'contain',
      'background-position': 'center',
      'background-repeat': 'no-repeat',
      'background-color': background.color || '#eef1f4',
      transform: `translate3d(${this.planePanX}px, ${this.planePanY}px, 0) scale(${this.planeZoom})`
    };
  }

  get backgroundColor(): string {
    return this.viewService.getHome2dBackground().color || '#eef1f4';
  }

  get planeZoomPercent(): number {
    return Math.round(this.planeZoom * 100);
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
        isFull: false,
        color: this.backgroundColor,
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

  getDevice(deviceId: string) {
    return this.dataService.device?.dict?.[deviceId];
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

  getDeviceStatusText(deviceId: string): string {
    return this.deviceService.getDeviceStatusShortText(this.dataService.device?.dict?.[deviceId]);
  }

  getDeviceStatusTone(deviceId: string): string {
    return this.deviceService.getDeviceStatusTone(this.dataService.device?.dict?.[deviceId]);
  }

  onPlaneWheel(event: WheelEvent) {
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
    this.setPlaneZoom(this.planeZoom * factor, event.clientX, event.clientY);
  }

  onPlanePointerDown(event: PointerEvent) {
    const target = event.target as HTMLElement;
    if (target?.closest?.('.plane-device-card, .plane-sidebar')) return;
    event.preventDefault();
    this.planePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.planeCanvas?.nativeElement?.setPointerCapture?.(event.pointerId);
    if (this.planePointers.size >= 2) {
      this.beginPinchGesture();
      return;
    }
    this.gestureStartPoint = { x: event.clientX, y: event.clientY };
    this.gestureStartPan = { x: this.planePanX, y: this.planePanY };
  }

  onPlanePointerMove(event: PointerEvent) {
    if (!this.planePointers.has(event.pointerId)) return;
    event.preventDefault();
    this.planePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const points = Array.from(this.planePointers.values());
    if (points.length >= 2) {
      const first = points[0];
      const second = points[1];
      const distance = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
      const midpoint = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const zoom = this.clampPlaneZoom(this.pinchStartZoom * distance / Math.max(1, this.pinchStartDistance));
      const rect = this.planeCanvas?.nativeElement?.getBoundingClientRect();
      if (rect) {
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        this.planeZoom = zoom;
        this.planePanX = midpoint.x - centerX - zoom * this.pinchAnchor.x;
        this.planePanY = midpoint.y - centerY - zoom * this.pinchAnchor.y;
        this.clampPlanePan();
      }
      return;
    }
    if (this.planeZoom <= 1) return;
    this.planePanX = this.gestureStartPan.x + event.clientX - this.gestureStartPoint.x;
    this.planePanY = this.gestureStartPan.y + event.clientY - this.gestureStartPoint.y;
    this.clampPlanePan();
  }

  onPlanePointerUp(event: PointerEvent) {
    if (!this.planePointers.has(event.pointerId)) return;
    this.planePointers.delete(event.pointerId);
    try { this.planeCanvas?.nativeElement?.releasePointerCapture?.(event.pointerId); } catch (_error) { }
    const remaining = Array.from(this.planePointers.values());
    if (remaining.length >= 2) {
      this.beginPinchGesture();
    } else if (remaining.length === 1) {
      this.gestureStartPoint = { ...remaining[0] };
      this.gestureStartPan = { x: this.planePanX, y: this.planePanY };
    } else {
      this.pinchStartDistance = 0;
    }
  }

  resetPlaneZoom() {
    this.planeZoom = 1;
    this.planePanX = 0;
    this.planePanY = 0;
  }

  adjustPlaneZoom(delta: number) {
    const rect = this.planeCanvas?.nativeElement?.getBoundingClientRect();
    this.setPlaneZoom(
      this.planeZoom + delta,
      rect ? rect.left + rect.width / 2 : undefined,
      rect ? rect.top + rect.height / 2 : undefined
    );
  }

  async pickBackgroundColor() {
    const EyeDropperConstructor = (window as any).EyeDropper;
    if (typeof EyeDropperConstructor === 'function') {
      try {
        const result = await new EyeDropperConstructor().open();
        if (result?.sRGBHex) await this.saveBackgroundColor(result.sRGBHex);
        return;
      } catch (error) {
        if ((error as any)?.name === 'AbortError') return;
      }
    }
    this.backgroundColorInput?.nativeElement?.click();
  }

  async onBackgroundColorChange(event: Event) {
    const color = String((event.target as HTMLInputElement)?.value || '');
    await this.saveBackgroundColor(color);
  }

  private async saveBackgroundColor(color: string) {
    if (!/^#[0-9a-f]{6}$/i.test(color)) return;
    const current = this.viewService.getHome2dBackground();
    const saved = await this.viewService.setHome2dBackground({
      ...current,
      color,
      updatedAt: Date.now()
    });
    if (!saved) this.noticeService.showToast('背景颜色保存失败');
    this.cd.detectChanges();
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
    }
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
    const rect = this.planeViewport?.nativeElement?.getBoundingClientRect();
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

  private setPlaneZoom(value: number, anchorClientX?: number, anchorClientY?: number) {
    const nextZoom = this.clampPlaneZoom(value);
    const rect = this.planeCanvas?.nativeElement?.getBoundingClientRect();
    if (rect && Number.isFinite(anchorClientX) && Number.isFinite(anchorClientY)) {
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const localX = (Number(anchorClientX) - centerX - this.planePanX) / this.planeZoom;
      const localY = (Number(anchorClientY) - centerY - this.planePanY) / this.planeZoom;
      this.planePanX = Number(anchorClientX) - centerX - nextZoom * localX;
      this.planePanY = Number(anchorClientY) - centerY - nextZoom * localY;
    }
    this.planeZoom = nextZoom;
    this.clampPlanePan();
  }

  private beginPinchGesture() {
    const points = Array.from(this.planePointers.values());
    if (points.length < 2) return;
    const first = points[0];
    const second = points[1];
    const midpoint = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
    const rect = this.planeCanvas?.nativeElement?.getBoundingClientRect();
    if (!rect) return;
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    this.pinchStartDistance = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
    this.pinchStartZoom = this.planeZoom;
    this.pinchAnchor = {
      x: (midpoint.x - centerX - this.planePanX) / this.planeZoom,
      y: (midpoint.y - centerY - this.planePanY) / this.planeZoom
    };
  }

  private clampPlaneZoom(value: number): number {
    return Math.max(0.5, Math.min(4, Math.round(Number(value) * 100) / 100 || 1));
  }

  private clampPlanePan() {
    const rect = this.planeCanvas?.nativeElement?.getBoundingClientRect();
    if (!rect || this.planeZoom <= 1) {
      this.planePanX = 0;
      this.planePanY = 0;
      return;
    }
    const maxX = rect.width * (this.planeZoom - 1) / 2;
    const maxY = rect.height * (this.planeZoom - 1) / 2;
    this.planePanX = Math.max(-maxX, Math.min(maxX, this.planePanX));
    this.planePanY = Math.max(-maxY, Math.min(maxY, this.planePanY));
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
