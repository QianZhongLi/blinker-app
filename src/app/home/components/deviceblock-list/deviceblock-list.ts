import { DeviceRegistrationDirectoryService } from 'src/app/core/services/device-registration-directory.service';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  Optional,
  Output,
  ViewChild,
} from '@angular/core';

import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import Sortable from 'sortablejs';
import { ToastController } from '@ionic/angular/standalone';
import { RoomService, roomErrorMessage } from 'src/app/sections/room/room.service';
import { DataService } from 'src/app/core/services/data.service';
import { DeviceUiPort } from 'src/app/core/device-v2/device-ui.port';
import { UserService } from 'src/app/core/services/user.service';
import { Deviceblock } from '../deviceblock/deviceblock';
import { getDeviceRoute } from './device-navigation';

@Component({
  selector: 'deviceblock-list',
  templateUrl: 'deviceblock-list.html',
  styleUrls: ['deviceblock-list.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Deviceblock],
})

export class DeviceblockListComponent implements AfterViewInit, OnDestroy {
  @Output() swipeEnabled = new EventEmitter<boolean>();
  @Output() refresherEnabled = new EventEmitter<boolean>();
  @Input() roomName?: string;
  @ViewChild('sortbox') sortbox: ElementRef<HTMLElement>;

  private cardRead?: AbortController;
  private appActive = true;
  private viewInitialized = false;
  private sortable: any;
  private isSorting = false;
  private sortingOrder?: string[];
  private sortingRawOrder?: string[];
  private sortingSlots?: Array<{ node: HTMLElement; anchor: Comment }>;
  private suppressNavigationUntil = 0;

  private readonly sortableOptions = {
    animation: 160,
    delay: 450,
    delayOnTouchOnly: false,
    touchStartThreshold: 5,
    fallbackTolerance: 4,
    forceFallback: true,
    fallbackOnBody: true,
    fallbackClass: 'sdrag',
    ghostClass: 'sghost',
    chosenClass: 'schosen',
    dragClass: 'sdrag',
    draggable: '.deviceblock',
    filter: 'button, a, input, select, textarea',
    preventOnFilter: false,
    dataIdAttr: 'data-id',
    onChoose: () => {
      this.sortingRawOrder = this.rawDeviceDataList;
      this.sortingOrder = this.deviceDataList.slice();
      this.captureSortingSlots();
      this.isSorting = true;
      this.suppressNavigationUntil = Number.POSITIVE_INFINITY;

      this.setParentGesturesEnabled(false);
    },
    onStart: () => {
      // `onChoose` reserves the gesture as soon as the long-press delay ends.
      // Keep this as a fallback in case Sortable changes that event ordering.
      if (!this.isSorting) {
        this.sortingRawOrder = this.rawDeviceDataList;
        this.sortingOrder = this.deviceDataList.slice();
        this.captureSortingSlots();
        this.isSorting = true;
        this.suppressNavigationUntil = Number.POSITIVE_INFINITY;

        this.setParentGesturesEnabled(false);
      }
    },
    onEnd: (event: any) => {
      const displayed = this.sortingOrder, raw = this.sortingRawOrder;
      if (displayed && raw && this.sortable) {
        const order: string[] = this.sortable.toArray();
        // Pointer indices belong to the folded DOM. Keep that DOM unchanged
        // throughout the gesture and identify both movement and restoration by ID.
        const visible = new Set(displayed);
        const valid = order.length === displayed.length && new Set(order).size === order.length
          && order.every(id => visible.has(id));
        const restored = this.restoreSortingSlots();
        if (valid && restored && order.some((id, i) => id !== displayed[i])) {
          let i = 0;
          const merged = raw.map(id => visible.has(id) ? order[i++] : id);
          void this.saveDeviceList(merged);
        }
      }

      this.finishSorting();
    },
    // Sortable emits unchoose before end, including when a press is cancelled.
    onUnchoose: () => queueMicrotask(() => this.finishSorting()),
  };

  private captureSortingSlots(): void {
    const container = this.sortbox.nativeElement;
    this.sortingSlots = (this.sortingOrder ?? []).map(id => {
      const node = Array.from(container.children).find((n: HTMLElement) => n.dataset['id'] === id) as HTMLElement;
      if (!node) return undefined;
      const anchor = container.ownerDocument.createComment('device-sort-slot');
      container.insertBefore(anchor, node);
      return { node, anchor };
    }).filter((slot): slot is { node: HTMLElement; anchor: Comment } => !!slot);
  }

  private restoreSortingSlots(): boolean {
    const container = this.sortbox.nativeElement, slots = this.sortingSlots;
    this.sortingSlots = undefined;
    const valid = !!slots && slots.length === this.sortingOrder?.length
      && slots.every(s => s.anchor.parentNode === container && s.node.parentNode === container);
    if (valid) for (const slot of slots) container.insertBefore(slot.node, slot.anchor);
    for (const slot of slots ?? []) slot.anchor.remove();
    return valid;
  }

  get deviceDataList(): string[] {
    if (this.sortingOrder) return this.sortingOrder;

    const raw = this.rawDeviceDataList;
    return this.isSorting ? raw : this.dataService.registrationDisplayIds?.(raw) ?? raw;
  }

  private get rawDeviceDataList(): string[] {
    const list: string[] = typeof this.roomName === 'undefined'
      ? this.dataService.device?.list || []
      : this.dataService.room?.dict?.[this.roomName] || [];

    return list.filter(id => !!this.deviceDataDict[id]).sort((left, right) => (
      Number(this.deviceUi.isOnline(right)) - Number(this.deviceUi.isOnline(left))
    ));
  }

  set deviceDataList(list: string[]) {
    if (typeof this.roomName === 'undefined') {
      if (this.dataService.device) this.dataService.device.list = list;

      return;
    }

    if (this.dataService.room?.dict) {
      this.dataService.room.dict[this.roomName] = list;
    }
  }

  get deviceDataDict() {
    return this.dataService.device?.dict || {};
  }

  constructor(
    private userService: UserService,
    private rooms: RoomService,
    private toast: ToastController,
    private router: Router,
    private dataService: DataService,
    private deviceUi: DeviceUiPort,
    private cd: ChangeDetectorRef,
    destroyRef: DestroyRef,
    @Optional() private readonly registrationDirectory?: DeviceRegistrationDirectoryService,
  ) {
    this.dataService.userDataLoader
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(() => {
        this.cd.markForCheck();
      });

    this.dataService.deviceDataLoader
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(() => {
        this.cd.markForCheck();
        this.refreshCardStates();
      });

    this.dataService.deviceDirectoryChanged?.pipe(takeUntilDestroyed(destroyRef))
      .subscribe(() => this.cd.markForCheck());

    this.deviceUi.appActive
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(active => {
        this.appActive = active;

        this.refreshCardStates();
      });

    this.router.events
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(event => {
        if (event instanceof NavigationStart) this.cardRead?.abort();
        if (event instanceof NavigationEnd) this.refreshCardStates();
      });
  }

  ngAfterViewInit() {
    this.viewInitialized = true;

    this.sortable = new Sortable(
      this.sortbox.nativeElement,
      this.sortableOptions
    );
    this.refreshCardStates();
  }

  ngOnDestroy() {
    this.cardRead?.abort();
    this.sortable?.destroy();

    this.sortable = undefined;
  }

  isWideDevice(deviceId: string) {
    const device = this.deviceDataDict[deviceId];

    if (!device) return false;

    const card = device.config?.card;

    if (card?.layout === 'standard') return false;
    if (card?.layout === 'wide') return true;
    // 宽卡快捷按钮暂时停用，不再因按钮配置自动切换为整行布局。
    // if ((card?.actions?.length || 0) > 0) return true;
    if ((card?.metrics?.length || 0) > 2) return true;

    const numericDataCount = Object.values(device.data || {}).filter(
      (value) => typeof value === 'number' && Number.isFinite(value)
    ).length;

    return numericDataCount > 2;
  }

  gotoDashboard(deviceId: string) {
    if (Date.now() < this.suppressNavigationUntil) return;
    if (!this.deviceDataDict[deviceId]) return;

    void this.router.navigate(getDeviceRoute(deviceId));
  }

  private async saveDeviceList(order: string[]): Promise<void> {
    if (!this.sortable) return;

    if (typeof this.roomName === 'undefined') {
      try {
        this.dataService.saveDeviceOrder(order);
        // Keep the legacy sync path; local durability is acknowledged separately.
        if (this.dataService.auth) void this.userService.saveUserConfig({ deviceList: order });
      } catch {
        const toast = await this.toast.create({ message: '设备顺序未保存，请刷新设备列表后重试。', duration: 3000 });
        await toast.present();
      }
      this.cd.markForCheck();
      return;
    }

    const revision = this.dataService.roomRevision;
    const draft = structuredClone(this.dataService.room);

    draft.dict[this.roomName] = order;

    this.sortable.option('disabled', true);

    try {
      if (revision === null) throw new Error('区域尚未同步');

      await this.rooms.saveData(draft, revision, this.dataService.sessionEpoch);
    } catch (error) {
      const toast = await this.toast.create({ message: roomErrorMessage(error), duration: 3000 });

      await toast.present();
    } finally {
      this.sortable?.option('disabled', false);
      this.cd.markForCheck();
    }
  }

  private finishSorting() {
    if (!this.isSorting) return;
    if (this.sortingSlots) this.restoreSortingSlots();

    this.isSorting = false;
    this.sortingOrder = undefined;
    this.sortingRawOrder = undefined;
    this.suppressNavigationUntil = Date.now() + 300;

    this.setParentGesturesEnabled(true);
    this.cd.markForCheck();
  }

  private setParentGesturesEnabled(enabled: boolean) {
    this.swipeEnabled.emit(enabled);
    this.refresherEnabled.emit(enabled);
  }

  private refreshCardStates(): void {
    this.cardRead?.abort();

    if (!this.viewInitialized || !this.appActive
      || this.router.url.split(/[?#]/, 1)[0] !== '/home/device') return;

    const controller = new AbortController();

    this.cardRead = controller;

    void Promise.allSettled([this.deviceUi.refreshCardStates(this.deviceDataList, controller.signal),
      this.registrationDirectory?.refresh(this.rawDeviceDataList, controller.signal)])
      .finally(() => {
        if (this.cardRead === controller) this.cardRead = undefined;
      });
  }

  // The parent tab owns cancellable BLE discovery for the whole inventory.
  // Lists only read cached Cloud state; room lists must not start extra scans.
}
