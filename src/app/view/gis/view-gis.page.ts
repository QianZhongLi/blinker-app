import { Component, ViewChild, ElementRef } from '@angular/core';
import { NavController } from '@ionic/angular';
import { GeolocationService } from 'src/app/core/services/geolocation.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { Router } from '@angular/router';
import { ViewService } from '../../core/services/view.service';
import { DataService } from 'src/app/core/services/data.service';
import { NoticeService } from 'src/app/core/services/notice.service';
import { Subscription } from 'rxjs';

declare var L;
declare var HeatmapOverlay;

@Component({
  selector: 'view-gis',
  templateUrl: './view-gis.page.html',
  styleUrls: ['./view-gis.page.scss'],
})
export class ViewGisPage {

  mymap;
  markerClusterLayer;
  heatmapLayer;

  get latitude() {
    return this.geolocationService.latitude
  }

  get longitude() {
    return this.geolocationService.longitude
  }

  get deviceDataDict() {
    return this.dataService.device ? this.dataService.device.dict : {}
  }

  get deviceDataList() {
    return this.dataService.device ? this.dataService.device.list : []
  }

  get appMqttStatusText() {
    return this.deviceService.getAppMqttStatusText();
  }

  selectedDevice;
  amapApiUrl = '';
  amapKey = '';
  amapSecurityKey = '';
  apiKeyVisible = false;
  securityKeyVisible = false;
  private initSubscription?: Subscription;

  @ViewChild('mapView', { read: ElementRef, static: true }) mapView: ElementRef

  constructor(
    private geolocationService: GeolocationService,
    private deviceService: DeviceService,
    private router: Router,
    private viewService: ViewService,
    private dataService: DataService,
    private noticeService: NoticeService,
    private navCtrl: NavController
  ) {
    const config = this.geolocationService.getAmapConfig();
    this.amapApiUrl = config.apiUrl;
    this.amapKey = config.apiKey;
    this.amapSecurityKey = config.securityKey;
  }

  back() {
    this.navCtrl.navigateBack('/view/home');
  }

  toggleApiKey() {
    this.apiKeyVisible = !this.apiKeyVisible;
  }

  toggleSecurityKey() {
    this.securityKeyVisible = !this.securityKeyVisible;
  }

  saveMapConfig() {
    const apiUrl = String(this.amapApiUrl || '').trim();
    if (apiUrl && !/^https?:\/\/\S+$/i.test(apiUrl)) {
      this.noticeService.showToast('请输入完整的 http/https API 地址');
      return;
    }
    if (this.geolocationService.setAmapConfig(apiUrl, this.amapKey, this.amapSecurityKey)) {
      this.amapApiUrl = apiUrl;
      this.noticeService.showToast('地图配置已保存到本机');
    }
  }

  ngAfterViewInit() {
    this.viewService.disableMenuSwipe();
    this.initMap();
    setTimeout(() => {
      if (this.mymap) this.mymap.invalidateSize();
    }, 300);
    this.initSubscription = this.dataService.initCompleted.subscribe(state => {
      if (state) {
        this.renderDeviceLayers();
        setTimeout(() => {
          if (this.mymap) this.mymap.invalidateSize();
        }, 300);
      }
    });
    this.geolocationService.getUserPosition().then(result => {
      if (result && this.mymap) {
        this.mymap.setView([this.latitude, this.longitude], 18);
      }
    })
  }

  ngOnDestroy(): void {
    this.initSubscription?.unsubscribe();
    if (typeof this.mymap != 'undefined')
      this.mymap.remove();
  }

  initMap() {
    this.mymap = L.map(this.mapView.nativeElement, {
      center: [this.latitude, this.longitude],
      zoom: 18,
      attributionControl: false,
      zoomControl: false,
      dragging: true,
      scrollWheelZoom: true,
      doubleClickZoom: true,
      boxZoom: true,
      keyboard: true,
      touchZoom: true,
      tap: true
    });
    L.tileLayer.chinaProvider('GaoDe.Normal.Map', {
      maxZoom: 18,
      minZoom: 5
    }).addTo(this.mymap);
    const myIcon = L.icon({
      iconUrl: 'assets/img/map-me.png',
      iconSize: [36, 36],
      className: 'mapicon'
    });
    const marker = L.marker([this.latitude, this.longitude], { icon: myIcon }).addTo(this.mymap);
    marker.bindPopup('<b>您的位置</b>');
  }

  clearDeviceLayers() {
    if (this.markerClusterLayer && this.mymap && this.mymap.hasLayer(this.markerClusterLayer)) {
      this.mymap.removeLayer(this.markerClusterLayer);
    }
    this.markerClusterLayer = null;
  }

  loadDevicePosition() {
    const deviceIcon = L.icon({
      iconUrl: 'assets/img/map-device.png',
      iconSize: [36, 36],
      className: 'mapicon'
    });

    this.clearDeviceLayers();
    const markers = L.markerClusterGroup();
    for (const deviceId of this.deviceDataList) {
      const device = this.deviceDataDict[deviceId];
      const position = device && device.config ? device.config.position : null;
      if (!position || !Array.isArray(position.location) || position.location.length < 2) continue;
      const longitude = position.location[0];
      const latitude = position.location[1];
      const marker = L.marker([latitude, longitude], { icon: deviceIcon });
      marker.bindPopup(`<div>${device.config.customName}</div>`);
      marker.on('click', () => {
        this.selectedDevice = device
      })
      marker.on('popupclose', () => {
        this.selectedDevice = null
      })
      markers.addLayer(marker)
    }
    this.markerClusterLayer = markers;
    this.mymap.addLayer(markers);
    return markers.getLayers().length;
  }

  showDeviceInfo() {

  }

  showDefaultInfo() {

  }

  searchDevice() {

  }

  initHeatmap() {
    const cfg = {
      radius: 0.05,
      maxOpacity: .6,
      scaleRadius: true,
      useLocalExtrema: true,
      latField: 'lat',
      lngField: 'lng',
      valueField: 'count',
    };
    this.heatmapLayer = new HeatmapOverlay(cfg);
  }

  loadHeatData(heatkey) {
    const heatData = {
      max: 0,
      min: 0,
      data: []
    };

    for (const deviceName of this.deviceDataList) {
      const device = this.deviceDataDict[deviceName];
      const position = device && device.config ? device.config.position : null;
      if (!position || !Array.isArray(position.location) || position.location.length < 2) continue;
      const value = Number(device.data[heatkey]);
      if (!Number.isFinite(value)) continue;
      const longitude = position.location[0];
      const latitude = position.location[1];
      heatData.data.push({ lng: longitude, lat: latitude, count: value });
      heatData.max = Math.max(heatData.max, value);
      heatData.min = heatData.data.length === 1 ? value : Math.min(heatData.min, value);
    }

    if (heatData.data.length === 0) {
      return 0;
    }

    heatData.max = Math.max(heatData.max, heatData.min + 1);
    this.heatmapLayer.setData(heatData);
    return heatData.data.length;
  }

  resolveHeatmapKey() {
    const preferredKeys = ['aqi', 'pm25', 'pm10', 'temperature', 'temp', 'humi', 'humidity', 'co2'];
    const reservedKeys = new Set(['state', 'enable', 'version', 'newVersion', 'hasNewVersion']);

    for (const key of preferredKeys) {
      for (const deviceName of this.deviceDataList) {
        const value = this.deviceDataDict[deviceName] && this.deviceDataDict[deviceName].data
          ? this.deviceDataDict[deviceName].data[key]
          : undefined;
        if (typeof value === 'number' && Number.isFinite(value)) {
          return key;
        }
      }
    }

    for (const deviceName of this.deviceDataList) {
      const data = this.deviceDataDict[deviceName] ? this.deviceDataDict[deviceName].data : null;
      if (!data) continue;
      for (const key of Object.keys(data)) {
        if (reservedKeys.has(key)) continue;
        if (typeof data[key] === 'number' && Number.isFinite(data[key])) {
          return key;
        }
      }
    }

    return '';
  }

  renderDeviceLayers() {
    if (!this.mymap) return;
    this.loadDevicePosition();

    if (!this.heatmap || !this.heatmapLayer) return;
    const heatKey = this.resolveHeatmapKey();
    if (!heatKey) {
      this.heatmap = false;
      if (this.mymap.hasLayer(this.heatmapLayer)) {
        this.mymap.removeLayer(this.heatmapLayer);
      }
      return;
    }

    if (!this.mymap.hasLayer(this.heatmapLayer)) {
      this.mymap.addLayer(this.heatmapLayer);
    }
    this.loadHeatData(heatKey);
  }

  goto(page) {
    this.router.navigate([page])
  }

  waiting = false;
  refresh() {
    this.waiting = true;
    this.deviceService.queryDevices();
    this.renderDeviceLayers();
    setTimeout(() => {
      this.renderDeviceLayers();
      this.waiting = false;
    }, 1200);
  }

  heatmap = false;
  heatmapLoaded = false;
  switchHeatmap() {
    if (!this.heatmapLoaded) {
      this.initHeatmap();
      this.heatmapLoaded = true;
    }

    if (this.heatmap) {
      this.heatmap = false;
      if (this.heatmapLayer && this.mymap.hasLayer(this.heatmapLayer)) {
        this.mymap.removeLayer(this.heatmapLayer);
      }
      return;
    }

    const heatKey = this.resolveHeatmapKey();
    if (!heatKey) {
      this.noticeService.showToast('当前没有可用于热力图的数值数据');
      return;
    }

    this.heatmap = true;
    if (!this.mymap.hasLayer(this.heatmapLayer)) {
      this.mymap.addLayer(this.heatmapLayer);
    }

    if (this.loadHeatData(heatKey) === 0) {
      this.heatmap = false;
      this.mymap.removeLayer(this.heatmapLayer);
      this.noticeService.showToast('当前没有可用于热力图的数值数据');
    }
  }

  switchSearchbar() {

  }

}
