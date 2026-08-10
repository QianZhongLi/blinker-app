import { Component, OnDestroy, OnInit, ViewChild, ElementRef } from '@angular/core';
import { DeviceService } from 'src/app/core/services/device.service';
import { GeolocationService } from 'src/app/core/services/geolocation.service';
import { ActivatedRoute } from '@angular/router';
import { NavController } from '@ionic/angular';
import { DataService } from 'src/app/core/services/data.service';
import { NoticeService } from 'src/app/core/services/notice.service';
import { Observable } from 'rxjs';
import { SpatialHome, SpatialHomeService } from 'src/app/core/services/spatial-home.service';
declare var L;

@Component({
  selector: 'app-device-location',
  templateUrl: './device-location.page.html',
  styleUrls: ['./device-location.page.scss'],
})
export class DeviceLocationPage implements OnInit, OnDestroy {

  mymap;
  centerPosition;
  btnDisabled = true;
  id;
  device;
  locationMode: 'geo' | 'space' = 'geo';
  spatialHomes: SpatialHome[] = [];
  selectedHomeId = '';
  selectedRoomId = '';
  private initialized = false;
  private initSubscription: any;

  get isDiyDevice() {
    return this.device?.config?.isDiy
  }

  get latitude() {
    return this.geolocationService.latitude
  }

  get longitude() {
    return this.geolocationService.longitude
  }

  get address() {
    return this.geolocationService.address
  }

  @ViewChild('mapbox', { read: ElementRef, static: true }) map: ElementRef;

  constructor(
    public deviceService: DeviceService,
    private dataService: DataService,
    private geolocationService: GeolocationService,
    private activatedRoute: ActivatedRoute,
    private navCtrl: NavController,
    private noticeService: NoticeService,
    private spatialHomeService: SpatialHomeService
  ) { }

  ngOnInit() {

  }

  ngAfterViewInit(): void {
    this.initSubscription = this.dataService.initCompleted.subscribe(result => {
      if (result) this.initializePage();
    });
    [0, 250, 1000].forEach(delay => setTimeout(() => this.initializePage(), delay));
  }

  ngOnDestroy() {
    this.initSubscription?.unsubscribe?.();
    this.mymap?.remove?.();
  }

  private initializePage() {
    if (this.initialized) return;
    const id = String(this.activatedRoute.snapshot.params['id'] || '');
    const device = this.dataService.device?.dict?.[id];
    if (!device) return;
    this.initialized = true;
    this.id = id;
    this.device = device;
    this.spatialHomes = this.spatialHomeService.homes;
    const assignment = this.spatialHomeService.getAssignment(this.id);
    const selected = assignment || this.spatialHomeService.active;
    this.selectedHomeId = selected.homeId;
    this.selectedRoomId = selected.roomId;
    this.locationMode = assignment ? 'space' : 'geo';
    this.geolocationService.getUserPosition().then(result => {
      if (!result || this.mymap) return;
      this.initMap();
      this.getAddress();
    });
  }

  get selectedHome() {
    return this.spatialHomes.find(home => home.id === this.selectedHomeId) || this.spatialHomes[0];
  }

  get availableRooms() {
    return this.selectedHome?.rooms || [];
  }

  setLocationMode(mode: 'geo' | 'space') {
    this.locationMode = mode;
    if (mode === 'geo') {
      setTimeout(() => this.mymap?.invalidateSize?.());
    }
  }

  selectSpatialHome(homeId: string) {
    const home = this.spatialHomes.find(item => item.id === homeId) || this.spatialHomes[0];
    if (!home) return;
    this.selectedHomeId = home.id;
    this.selectedRoomId = home.rooms[0]?.id || '';
    this.btnDisabled = false;
  }

  selectSpatialRoom(roomId: string) {
    this.selectedRoomId = roomId;
    this.btnDisabled = false;
  }

  saveSpatialLocation(navigateBack = true): boolean {
    if (!this.id || !this.selectedHomeId || !this.selectedRoomId) return false;
    this.spatialHomeService.assignDevice(this.id, {
      homeId: this.selectedHomeId,
      roomId: this.selectedRoomId
    });
    this.noticeService.showToast('设备空间已更新');
    this.btnDisabled = true;
    if (navigateBack) this.navCtrl.pop();
    return true;
  }

  openSpatialRoom() {
    if (!this.id || !this.selectedHomeId || !this.selectedRoomId) return;
    this.navCtrl.navigateForward('/floorplan-3d', {
      queryParams: {
        device: this.id,
        home: this.selectedHomeId,
        room: this.selectedRoomId,
        place: 1,
        return: `/device-manager/${this.id}/location`
      }
    });
  }

  initMap() {
    let longitude, latitude
    if (this.device.config.position && typeof this.device.config.position.location != 'undefined' && this.device.config.position.location.length != 0) {
      longitude = this.device.config.position.location[0]
      latitude = this.device.config.position.location[1]
      console.log(longitude, latitude);
    } else {
      longitude = this.longitude
      latitude = this.latitude
    }
    this.mymap = L.map(this.map.nativeElement, {
      center: [latitude, longitude],
      zoom: 13,
      attributionControl: false
    });
    L.tileLayer.chinaProvider('GaoDe.Normal.Map', {
      maxZoom: 18,
      minZoom: 5
    }).addTo(this.mymap);
    let markerIcon = L.icon({
      iconUrl: 'assets/img/marker.png',
      iconSize: [36, 36],
      className: 'mapicon'
    });
    let marker = L.marker([latitude, longitude], { icon: markerIcon }).addTo(this.mymap);
    marker.bindPopup(this.device.config.customName);
    this.mymap.on('move', () => {
      marker.setLatLng(this.mymap.getCenter())
    });
    this.mymap.on('moveend', () => {
      this.getAddress();
      this.btnDisabled = false;
    });
  }

  getAddress() {
    this.centerPosition = this.mymap.getCenter();
    this.geolocationService.getAddress([this.centerPosition.lng, this.centerPosition.lat]);
  }

  async saveGeolocation(navigateBack = true): Promise<boolean> {
    let newConfig = {
      "position": {
        "location": [this.centerPosition.lng, this.centerPosition.lat],
        "address": this.address
      }
    }
    console.log(newConfig);
    if (await this.deviceService.saveDeviceConfig(this.device, newConfig)) {
      this.deviceService.loadDeviceConfig(this.device);
      this.noticeService.showToast('geolocationUpdated')
      this.btnDisabled = true;
      if (navigateBack) {
        this.navCtrl.pop();
      }
      return true;
    }
    return false;
  }

  get publicMode() {
    return this.device?.config?.public != 0
  }

  set publicMode(val) {
    if (!this.device?.config) return;
    this.device.config.public = val ? 1 : 0;
  }

  changePublicMode() {
    let newConfig = {
      "public": this.publicMode
    }
    this.deviceService.saveDeviceConfig(this.device, newConfig)
  }

  canDeactivate(): Observable<boolean> | Promise<boolean> | boolean {
    if (this.btnDisabled) return true;
    return this.noticeService.confirmUnsavedChanges(() => this.locationMode === 'space'
      ? Promise.resolve(this.saveSpatialLocation(false))
      : this.saveGeolocation(false));
  }

}
