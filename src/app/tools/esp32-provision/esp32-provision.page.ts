import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  NgZone,
  OnDestroy,
  OnInit,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Capacitor, PluginListenerHandle } from '@capacitor/core';

import {
  AlertController,
  IonBackButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonTitle,
  IonToolbar,
  NavController,
  ToastController,
} from '@ionic/angular/standalone';
import { ActivatedRoute } from '@angular/router';
import { isLogicalDeviceReferenceId } from 'src/app/core/protocol/device-v2/logical-device-reference';
import { API } from 'src/app/configs/api.config';
import { environment } from 'src/environments/environment';
import { BlePhaseDiagnostics } from 'src/app/core/device-v2/ble-direct/phase-diagnostics';
import { NativePhaseAdapter } from 'src/app/core/device-v2/ble-direct/native-phase-adapter';
import { BleScanFeedback } from './ble-scan-feedback';
import { UnoWifiAdapter, unoWifiProfile, UnoWifiNetwork } from 'src/app/core/device-v2/ble-direct/uno-wifi';
import { CapacitorBleDirectRecordLink, discoverBlinkerDevices, BleDirectTarget } from 'src/app/core/device-v2/ble-direct/transport';
import { BleApplicationMode } from 'src/app/core/device-v2/ble-direct/wire';
import { BleControllerCredential } from 'src/app/core/device-v2/ble-direct/credential-store';
import { bleScanner } from 'src/app/core/bluetooth/scan';
import { assertDeviceV2AccountContext, captureDeviceV2AccountContext,
  DeviceV2AccountContext } from 'src/app/core/device-v2/account-scope';
import {
  CapacitorBleControllerCredentialStore,
  clearBleControllerCredentialSecrets,
} from 'src/app/core/device-v2/ble-direct';
import { CapacitorEsp32ProvisioningTransport } from 'src/app/core/device-v2/provisioning/capacitor-esp32-wifiprov.transport';
import { prepareAndroidProvisioningService } from 'src/app/core/device-v2/provisioning/android-gatt-service';
import {
  decodeBlinkerConfigInfo,
  encodeBlinkerConfigInfoRequest,
  configureBlinkerAccess,
  BLINKER_CONFIG_ENDPOINT,
  BlinkerConfigOperation,
  BlinkerConfigInfo,
} from 'src/app/core/device-v2/provisioning/esp32-wifiprov';
import { DeviceUiPort } from 'src/app/core/device-v2/device-ui.port';
import { WiFiProvAdmin, WiFiProvIdentity } from 'src/app/core/device-v2/provisioning/wifiprov-admin';
import { WiFiProvAllocation } from 'src/app/core/device-v2/provisioning/wifiprov-allocation';
import { CapacitorWiFiProvAllocationStore } from 'src/app/core/device-v2/provisioning/wifiprov-allocation-store';
import { WiFiProvRetirement } from 'src/app/core/device-v2/provisioning/wifiprov-retirement';
import { provisioningCloudWindows, SoftApNetworkSession, SoftApWindowPhase,
  waitForSoftApGateway } from 'src/app/core/device-v2/provisioning/softap-network-session';
import { sameBytes } from 'src/app/core/device-v2/ble-direct/wire';
import { DeviceV2ManagementService } from 'src/app/core/services/device-v2-management.service';
import { DataService } from 'src/app/core/services/data.service';
import { UserService } from 'src/app/core/services/user.service';
import { DeviceKeyContext } from 'src/app/core/model/response.model';
import {
  BleDevice,
  DeviceOptions,
  PlatformCapabilities,
  ProvisionResult,
  ProvisioningDevice,
  WifiNetwork,
  WiFiProv,
  WiFiProvTransport,
} from 'capacitor-wifiprov';

type ProvisionPhase =
  | 'idle'
  | 'permissions'
  | 'scanning'
  | 'selecting'
  | 'connecting'
  | 'ready'
  | 'provisioning'
  | 'success'
  | 'error';

interface SavedNetwork {
  ssid: string;
  password: string;
  remember: boolean;
}

interface AllocationBase {
  logicalDeviceId: string;
  deviceKey: string;
  deviceInstanceId: Uint8Array;
  accessEpoch: number;
}

type PreservedAccessAllocation = AllocationBase & {
  preserveAccess: true;
  credentialStored: true;
};

type CloudOnlyAllocation = AllocationBase & {
  preserveAccess: false;
  credentialStored: true;
};

type BootstrapAllocation = AllocationBase & {
  preserveAccess: false;
  directBootstrap: true;
  credentialVersion: number;
  locator: string;
};

type DeviceAllocation =
  | PreservedAccessAllocation
  | CloudOnlyAllocation
  | BootstrapAllocation;

@Component({
  selector: 'app-esp32-provision',
  templateUrl: './esp32-provision.page.html',
  styleUrls: ['./esp32-provision.page.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [
    FormsModule,
    IonBackButton,
    IonButtons,
    IonContent,
    IonHeader,
    IonTitle,
    IonToolbar,
  ],
})
export class Esp32ProvisionPage implements OnInit, OnDestroy {
  transport: WiFiProvTransport = 'ble';
  readonly security = 1;
  devicePrefix = 'BLINKER_';
  deviceName = 'BLINKER_';
  softApPassword = '';

  devices: BleDevice[] = [];
  selectedDevice?: ProvisioningDevice;
  networks: WifiNetwork[] = [];
  ssid = '';
  password = '';
  passwordVisible = false;
  rememberNetwork = false;
  scanningNetworks = false;
  openingDevice = false;
  blinkerDeviceName = 'ESP32 WiFiBLE';

  phase: ProvisionPhase = 'idle';
  statusMessage = '选择配网方式并连接处于配网模式的 ESP32';
  progress = 0;
  result?: ProvisionResult;
  capabilities?: PlatformCapabilities;
  readonly nativeSupported = Capacitor.isNativePlatform();

  private listeners: PluginListenerHandle[] = [];
  unoMode = false;
  unoLogicalDeviceId = '';
  private unoHandoffId = '';
  unoTargets: BleDirectTarget[] = [];
  selectedUnoTarget?: BleDirectTarget;
  unoPurpose?: 1 | 2;
  unoAuth: UnoWifiNetwork['auth'] = 1;
  unoHidden = false;
  unoSaved = false;
  private unoCredential?: BleControllerCredential;
  private unoSelectionOwner?: object;
  private unoAssertCurrent?: () => void;
  private unoUnsubscribe?: () => void;
  private unoAbort?: AbortController;
  private unoScan?: Promise<void>;
  private unoWork?: Promise<void>;
  private unoConsumed = false;
  private unoCloseUncertain = false;
  private readonly unoUsedWindows = new Set<string>();

  private get unoNetworkValid(): boolean {
    const size = new TextEncoder().encode(this.ssid).length;
    return size > 0 && size <= 32 && !this.ssid.includes('\0')
      && (this.unoAuth === 0 ? this.password.length === 0
        : this.unoAuth === 1 && /^[\x20-\x7e]{8,63}$/.test(this.password));
  }

  get unoOwnedDevices(): Array<{ id: string; name: string }> {
    return (this.dataService.device?.list ?? []).filter(id => (!this.unoHandoffId || id === this.unoHandoffId) && this.unoOwnedDevice(id)).map(id => {
      const device = this.dataService.getDevice(id)!;
      return { id, name: device.config?.customName || device.deviceName || '我的设备' };
    });
  }

  private unoOwnedDevice(id: string): boolean {
    const device = this.dataService.getDevice(id) as { logicalDeviceId?: string; state?: string; config?: { isShared?: boolean; isPreview?: boolean } } | undefined;
    return !!device && device.logicalDeviceId === id && device.state === 'active'
      && !device.config?.isShared && !device.config?.isPreview;
  }

  setUnoMode(): void {
    if (this.destroyed || this.isScanning || this.isConnecting || this.isProvisioning || this.sessionReady
      || this.scanningNetworks || this.openingDevice || this.unoCloseUncertain) return;
    this.unoMode = true; this.transport = 'ble'; this.devices = []; this.unoTargets = []; this.networks = []; this.result = undefined;
    this.unoLogicalDeviceId = this.unoHandoffId || this.reconfigureContext?.logicalDeviceId || '';
    this.unoPurpose = undefined; this.phase = 'idle';
    this.statusMessage = '选择已有设备，在 UNO 上开启配网后扫描；不会创建或重新授权设备';
  }

  private async startUnoScan(): Promise<void> {
    if (this.destroyed || !this.unoMode || this.isScanning || this.isConnecting || this.isProvisioning
      || this.selectedUnoTarget || this.unoCloseUncertain || !this.nativeSupported) return;
    if (!this.unoOwnedDevice(this.unoLogicalDeviceId)) { this.setError('请先选择当前账号的已有设备'); return; }
    const epoch = this.viewEpoch;
    this.phase = 'permissions';
    try {
      const account = this.currentAccount();
      // Retire the ESP32 owner before using ordinary Blinker service-data discovery.
      const closing = this.releasePlugin(true);
      await closing;
      if (this.destroyed || epoch !== this.viewEpoch) return;
      this.checkAccount(account);
      // This receipt closes the preceding owner only. The next UNO owner must
      // create a fresh leave/reentry cleanup barrier, just like acquireDiscovery.
      if (this.pluginRelease === closing) this.pluginRelease = undefined;
      const abort = this.unoAbort = new AbortController();
      this.phase = 'scanning'; this.unoTargets = [];
      this.statusMessage = '正在扫描处于配网模式的 UNO…';
      const work = (async () => {
        const found = await discoverBlinkerDevices(BleApplicationMode.Provisioning, 2500, abort.signal);
        this.checkAccount(account); abort.signal.throwIfAborted();
        if (epoch !== this.viewEpoch) throw Error('UNO_OWNER_CHANGED');
        this.unoTargets = found.filter(unoWifiProfile);
        this.phase = 'idle';
        this.statusMessage = this.unoTargets.length ? '请选择刚开启配网的 UNO' : '未发现 UNO，请在设备上开启配网后重试';
      })();
      this.unoScan = work;
      try { await work; } finally { if (this.unoScan === work) this.unoScan = undefined; }
    } catch (error) {
      if (!this.destroyed && epoch === this.viewEpoch) this.setError(this.errorMessage(error, 'UNO 扫描失败'));
    } finally { if (!this.destroyed) this.cdr.detectChanges(); }
  }

  async selectUnoDevice(target: BleDirectTarget): Promise<void> {
    if (this.destroyed || !this.unoMode || this.isScanning || this.isConnecting || this.isProvisioning
      || this.selectedUnoTarget || this.unoCloseUncertain || !this.unoTargets.includes(target) || !unoWifiProfile(target)) return;
    if (this.unoUsedWindows.has(hex(target.profile.modeLocator)) || this.unoUsedWindows.size >= 32) {
      this.setError('此次配网已使用，请在 UNO 上重新开启配网后再扫描'); return;
    }
    const id = this.unoLogicalDeviceId, epoch = this.viewEpoch;
    this.phase = 'selecting';
    let credential: BleControllerCredential | undefined;
    let owner: object | undefined;
    try {
      const account = this.currentAccount();
      if (!this.unoOwnedDevice(id)) throw Error('UNO_OWNER_REQUIRED');
      const closing = this.releasePlugin(true);
      await closing;
      if (this.destroyed || epoch !== this.viewEpoch || id !== this.unoLogicalDeviceId) return;
      this.checkAccount(account);
      if (this.pluginRelease === closing) this.pluginRelease = undefined;
      owner = {};
      this.unoSelectionOwner = owner;
      const scope = this.controllerCredentials.captureScope(id);
      credential = await this.controllerCredentials.load(id);
      if (this.destroyed || epoch !== this.viewEpoch || id !== this.unoLogicalDeviceId
        || this.unoSelectionOwner !== owner || !this.unoOwnedDevice(id)) throw Error('UNO_OWNER_CHANGED');
      scope(); this.checkAccount(account);
      if (!credential || credential.logicalDeviceId !== id || credential.state !== 'active'
        || credential.permissions !== 15 || credential.keyRotation || credential.accessEpoch <= 0
        || credential.credentialVersion <= 0) throw Error('UNO_INSTALLED_ADMIN_REQUIRED');
      const abort = this.unoAbort = new AbortController();
      this.unoCredential = credential;
      this.selectedUnoTarget = target;
      this.unoAssertCurrent = () => {
        if (this.destroyed || epoch !== this.viewEpoch || this.unoSelectionOwner !== owner) throw Error('UNO_OWNER_CHANGED');
        abort.signal.throwIfAborted(); scope(); this.checkAccount(account);
        if (this.destroyed || epoch !== this.viewEpoch || this.unoCredential !== credential
          || this.selectedUnoTarget !== target || this.unoLogicalDeviceId !== id || !this.unoOwnedDevice(id)) throw Error('UNO_OWNER_CHANGED');
      };
      const changes = this.controllerCredentials.subscribeChanges(id, () => abort.abort());
      const auth = this.dataService.authDataChanged.subscribe(() => {
        try { this.unoAssertCurrent?.(); } catch { abort.abort(); }
      });
      this.unoUnsubscribe = () => { changes(); auth.unsubscribe(); };
      this.unoAssertCurrent();
      this.unoConsumed = false; this.unoSaved = false; this.unoPurpose = undefined;
      this.phase = 'ready';
      this.statusMessage = '已选择 UNO；发送时会先核对设备管理员身份';
    } catch (error) {
      // A late old read may wipe its own decoded secret, never the successor's
      // credential, abort controller, subscriptions, account checks or UI.
      if (credential && this.unoCredential !== credential) clearBleControllerCredentialSecrets(credential);
      if (!this.destroyed && epoch === this.viewEpoch
        && (owner ? this.unoSelectionOwner === owner : !this.unoSelectionOwner)) {
        this.clearUnoSelection();
        this.setError(this.errorMessage(error, '无法读取此设备的管理员授权'));
      }
    }
  }

  private clearUnoSelection(): void {
    this.unoSelectionOwner = undefined;
    this.unoAbort?.abort();
    const unsubscribe = this.unoUnsubscribe; this.unoUnsubscribe = undefined;
    try { unsubscribe?.(); }
    finally {
      if (this.unoCredential) clearBleControllerCredentialSecrets(this.unoCredential);
      this.unoCredential = undefined; this.unoAssertCurrent = undefined; this.selectedUnoTarget = undefined;
      this.unoPurpose = undefined;
    }
  }

  private async provisionUno(): Promise<void> {
    if (!this.canProvision || !this.selectedUnoTarget || !this.unoCredential || !this.unoAssertCurrent
      || !this.unoAbort || !this.unoPurpose) return;
    const target = this.selectedUnoTarget, credential = this.unoCredential, check = this.unoAssertCurrent;
    const signal = this.unoAbort.signal, purpose = this.unoPurpose;
    this.unoConsumed = true; this.provisioningPending = true; this.phase = 'provisioning';
    this.unoUsedWindows.add(hex(target.profile.modeLocator));
    this.statusMessage = '正在核对 UNO 身份并保存网络配置…';
    const network: UnoWifiNetwork = { auth: this.unoAuth, hidden: this.unoHidden,
      ssid: new TextEncoder().encode(this.ssid), credential: new TextEncoder().encode(this.password) };
    const work = (async () => {
      let release: (() => void) | undefined;
      let link: CapacitorBleDirectRecordLink | undefined;
      let physicallyClosed = false;
      try {
        check(); release = await bleScanner.acquireExclusive(); check();
        link = new CapacitorBleDirectRecordLink({ signal, assertAcquire: check, assertActive: check });
        let closing: Promise<void> | undefined;
        // Delegate every carrier operation to the real link. Track only its actual
        // close receipt; adapter deadline/abort rejection is not a release receipt.
        const port = {
          connect: (value: BleDirectTarget) => link!.connect(value),
          waitForMode: (...args: Parameters<CapacitorBleDirectRecordLink['waitForMode']>) => link!.waitForMode(...args),
          sendRecord: (record: Uint8Array, timeout?: number) => link!.sendRecord(record, timeout),
          receiveRecord: (timeout?: number) => link!.receiveRecord(timeout),
          disconnect: () => closing ??= link!.disconnect().then(() => { physicallyClosed = true; }),
        };
        const result = await new UnoWifiAdapter(port, check).configure(target, credential, purpose, network, signal);
        check();
        if (result.state !== 'committed' || result.journalOnly !== true) throw Error('UNO_COMMIT_UNKNOWN');
        this.unoSaved = true; this.phase = 'success'; this.progress = 100;
        this.statusMessage = '网络配置已保存；设备是否联网请返回设备页另行查看';
      } catch (error) {
        if (!this.destroyed) this.setError('UNO 配置未确认保存；请在设备上重新开启配网后再操作');
      } finally {
        network.credential.fill(0); network.ssid.fill(0); this.password = '';
        if (!link || physicallyClosed) release?.();
        else { this.unoCloseUncertain = true; if (!this.destroyed) this.setError('蓝牙连接释放尚未确认，请退出 App 后核对设备'); }
        this.clearUnoSelection();
      }
    })();
    this.unoWork = work;
    try { await work; }
    finally { if (this.unoWork === work) this.unoWork = undefined; this.provisioningPending = false; if (!this.destroyed) this.cdr.detectChanges(); }
  }
  readonly phaseDiagnosticsEnabled = this.diagnosticOptIn();
  private readonly phaseDiagnostics = new BlePhaseDiagnostics(this.phaseDiagnosticsEnabled);
  private readonly nativePhase = new NativePhaseAdapter(this.phaseDiagnosticsEnabled);
  private diagnosticOwner?: { operationId: string; attemptId: number; epoch: number };
  private nativeDiagnosticRegistration?: Promise<boolean>;
  private nativeDiagnosticListenerEpoch?: number;
  private readonly nativeDiagnosticHandles = new Set<PluginListenerHandle>();
  private readonly scanFeedback = new BleScanFeedback();
  private scanRetryTimer?: ReturnType<typeof setTimeout>;

  private diagnostic<T>(work: () => T): T | undefined { try { return work(); } catch { return undefined; } }
  private retirePhaseDiagnostics(): void {
    this.diagnostic(() => this.nativePhase.retire());
    this.diagnostic(() => this.phaseDiagnostics.retire());
    this.diagnosticOwner = undefined;
  }
  get scanRetrySeconds(): number | null { return this.scanFeedback.retrySeconds; }
  private refreshScanRetry(): void {
    if (this.scanRetryTimer) clearTimeout(this.scanRetryTimer);
    this.scanRetryTimer = undefined;
    const epoch = this.viewEpoch;
    if (!this.destroyed && this.scanRetrySeconds !== 0) this.scanRetryTimer = setTimeout(() => {
      if (!this.destroyed && this.viewEpoch === epoch) { this.refreshScanRetry(); this.cdr.detectChanges(); }
    }, 1000);
  }

  private diagnosticOptIn(): boolean {
    if (Object.getOwnPropertyDescriptor(environment, 'labBleAttemptDiagnostics')?.value === true) return true;
    try { return !environment.production && typeof location !== 'undefined'
      && new URLSearchParams(location.search).get('bleAttemptDiagnostics') === '1'; }
    catch { return false; }
  }

  get nativePhaseObservations() { return this.phaseDiagnosticsEnabled ? this.diagnostic(() => this.nativePhase.snapshot()) ?? [] : []; }
  get jsPhaseObservations() { return this.phaseDiagnosticsEnabled ? this.diagnostic(() => this.phaseDiagnostics.snapshot()) ?? [] : []; }
  get scanPhaseObservations() { return this.phaseDiagnosticsEnabled ? this.scanFeedback.events : []; }

  private async registerNativeDiagnosticListener(): Promise<boolean> {
    if (!this.phaseDiagnosticsEnabled || this.destroyed) return false;
    const epoch = this.viewEpoch;
    if (this.nativeDiagnosticListenerEpoch === epoch) return true;
    if (this.nativeDiagnosticRegistration) return this.nativeDiagnosticRegistration;
    const work = (async () => {
      const handle = await WiFiProv.addListener('blePhaseDiagnostic', event => {
        if (!this.destroyed && !this.disposed && this.viewEpoch === epoch) {
          this.diagnostic(() => this.zone.run(() => {
            this.nativePhase.accept(event); this.cdr.detectChanges();
          }));
        }
      });
      const owned: PluginListenerHandle = { remove: async () => {
        await handle.remove(); this.nativeDiagnosticHandles.delete(owned);
      } };
      this.nativeDiagnosticHandles.add(owned);
      this.listeners.push(owned);
      if (this.destroyed || this.disposed || this.viewEpoch !== epoch) {
        await owned.remove();
        this.listeners = this.listeners.filter(value => value !== owned);
        return false;
      }
      this.nativeDiagnosticListenerEpoch = epoch;
      return true;
    })();
    this.nativeDiagnosticRegistration = work;
    try { return await work; }
    catch { return false; } // Diagnostics cannot replace a live business result.
    finally { if (this.nativeDiagnosticRegistration === work) this.nativeDiagnosticRegistration = undefined; }
  }
  private scanTimer?: ReturnType<typeof setTimeout>;
  private scanStopRequested = false;
  private wifiScanUncertain = false;
  private provisioningPending = false;
  private destroyed = false;
  private disposed = false;
  private viewEpoch = 0;
  private allocation?: DeviceAllocation;
  private rotationIdempotencyKey = '';
  private accountContext?: DeviceV2AccountContext;
  private reconfigureContext?: DeviceKeyContext;
  private pluginRelease?: Promise<void>;
  private pluginReleaseFailed = false;
  private discoveryLease?: Promise<() => void>;
  private discoveryStarting?: Promise<void>;
  private connectionStarting?: Promise<void>;
  private networkScan?: Promise<{ networks: WifiNetwork[] }>;
  private provisioningWork?: Promise<ProvisionResult>;
  private softApSession?: SoftApNetworkSession;
  private softApGatewayAuthority?: string;
  private softApCreation?: Readonly<DeviceOptions>;
  private gatewayRecovery?: AbortController;
  private gattPreparation?: Promise<void>;
  private gattCloseFailed = false;
  private readonly provisioningTransport = new CapacitorEsp32ProvisioningTransport();
  private readonly controllerCredentials: CapacitorBleControllerCredentialStore;
  private readonly allocationStore: CapacitorWiFiProvAllocationStore;

  private get identityTransport() {
    return this.softApSession ?? this.provisioningTransport;
  }

  private get provisioningManagement() {
    return provisioningCloudWindows(this.deviceManagement,
      work => this.softApSession ? this.softApSession.cloud(work) : work());
  }

  constructor(
    private zone: NgZone,
    private cdr: ChangeDetectorRef,
    private toastController: ToastController,
    private deviceManagement: DeviceV2ManagementService,
    private userService: UserService,
    private dataService: DataService,
    private deviceUi: DeviceUiPort,
    private route: ActivatedRoute,
    private navController: NavController,
    private alertController: AlertController,
  ) {
    this.controllerCredentials = new CapacitorBleControllerCredentialStore(
      () => captureDeviceV2AccountContext(this.dataService, API.BASE_URL),
    );
    this.allocationStore = new CapacitorWiFiProvAllocationStore(
      () => captureDeviceV2AccountContext(this.dataService, API.BASE_URL),
    );
  }

  get reconfiguring(): boolean {
    return !!this.reconfigureContext;
  }

  get isScanning(): boolean {
    return this.phase === 'scanning';
  }

  get isConnecting(): boolean {
    return (
      !!this.connectionStarting ||
      this.phase === 'selecting' ||
      this.phase === 'connecting' ||
      this.phase === 'permissions'
    );
  }

  get isProvisioning(): boolean {
    return this.provisioningPending || this.phase === 'provisioning';
  }

  get sessionReady(): boolean {
    return !!this.selectedUnoTarget || !!this.selectedDevice?.connected;
  }

  get canScanWifiNetworks(): boolean {
    return !this.unoMode && !this.unoCloseUncertain && this.sessionReady
      && !this.destroyed && !this.gattCloseFailed && !this.softApSession && !this.isConnecting
      && !this.isProvisioning && !this.openingDevice && !this.scanningNetworks && !this.networkScan && !this.wifiScanUncertain
      && this.phase !== 'success';
  }

  get canProvision(): boolean {
    if (this.unoMode) return !!this.selectedUnoTarget && !!this.unoCredential && !!this.unoPurpose
      && !this.unoConsumed && !this.unoSaved && !this.unoCloseUncertain && !this.destroyed
      && !this.isConnecting && !this.isProvisioning && this.unoNetworkValid;
    return this.canScanWifiNetworks
      && !!this.ssid.trim()
      && !!this.blinkerDeviceName.trim();
  }

  async ngOnInit(): Promise<void> {
    this.restoreNetwork();
    if (!this.loadReconfigureContext()) return;
    if (!await this.loadUnoHandoff()) return;
    if (!this.nativeSupported) return;

    await this.bindPluginEvents();
    try {
      this.capabilities = await WiFiProv.getCapabilities();
    } catch (error) {
      this.setError(this.errorMessage(error, '无法读取配网插件能力'));
    }
  }

  ngOnDestroy(): void {
    this.disposed = true;
    this.ionViewWillLeave();
  }

  ionViewWillLeave(): void {
    this.unoAbort?.abort();
    this.retirePhaseDiagnostics();
    this.scanFeedback.end('cancelled');
    if (this.scanRetryTimer) clearTimeout(this.scanRetryTimer);
    this.diagnosticOwner = undefined;
    this.viewEpoch++;
    this.destroyed = true;
    this.softApSession?.cancel();
    this.gatewayRecovery?.abort();
    this.clearScanTimer();
    void this.releasePlugin().catch(() => undefined);
    this.clearAllocation();
  }

  async ionViewWillEnter(): Promise<void> {
    if (!this.destroyed || this.disposed) return;
    const epoch = this.viewEpoch;
    try {
      await this.releasePlugin(true);
      if (this.disposed || epoch !== this.viewEpoch) return;
      this.destroyed = false;
      this.selectedDevice = undefined;
      this.devices = [];
      this.networks = [];
      this.phase = 'idle';
      this.result = undefined;
      this.progress = 0;
      this.statusMessage = '选择配网方式并连接处于配网模式的 ESP32';
      if (!this.loadReconfigureContext() || !await this.loadUnoHandoff()) return;
      // acquireDiscovery rebinds listeners only when a new native operation starts.
      this.cdr.detectChanges();
    } catch (error) {
      if (!this.disposed && epoch === this.viewEpoch) {
        this.destroyed = false;
        this.setError(this.errorMessage(error, '配网连接尚未释放，请重新开始以重试清理'));
      }
    }
  }

  setTransport(transport: WiFiProvTransport): void {
    if (this.unoCloseUncertain || this.destroyed || this.isScanning || this.isConnecting || this.isProvisioning
      || this.scanningNetworks || this.sessionReady || this.softApSession || this.openingDevice) return;
    this.clearUnoSelection(); this.unoMode = false; this.unoTargets = [];
    this.transport = transport;
    this.devices = [];
    this.phase = 'idle';
    this.statusMessage =
      transport === 'ble'
        ? '扫描并选择附近处于配网模式的 ESP32'
        : '输入 ESP32 临时热点信息后建立连接';
  }

  async toggleBleScan(): Promise<void> {
    if (this.isScanning) {
      await this.stopBleScan();
    } else {
      await this.startBleScan();
    }
  }

  async startBleScan(): Promise<void> {
    if (this.unoMode) return this.startUnoScan();
    if (this.destroyed || this.isScanning || this.isConnecting || this.isProvisioning
      || this.scanningNetworks || this.sessionReady || this.softApSession || this.openingDevice) return;
    const retry = this.scanRetrySeconds;
    if (retry !== 0) {
      this.statusMessage = retry === null ? '扫描节流时钟尚未确认，请稍候重试' : `扫描过于频繁，请等待 ${retry} 秒`;
      this.refreshScanRetry(); return;
    }
    if (!this.nativeSupported) {
      await this.showToast('ESP32 配网需要在 Android 或 iOS App 中使用');
      return;
    }

    const epoch = this.viewEpoch, attemptId = this.diagnostic(() => this.phaseDiagnostics.begin());
    this.scanFeedback.begin();
    try {
      await this.ensurePermissions();
      this.scanFeedback.advance('ownership');
      await this.acquireDiscovery();
      this.devices = [];
      this.phase = 'scanning';
      this.statusMessage = '正在扫描附近的 ESP32 配网设备…';
      this.scanStopRequested = false;
      this.scanFeedback.advance('native-start');
      this.discoveryStarting = WiFiProv.startBleScan({
        prefix: this.devicePrefix.trim() || undefined,
        security: this.security,
      }).then(() => undefined);
      await this.discoveryStarting;
      if (this.destroyed) return;
      if (this.viewEpoch !== epoch || this.phase !== 'scanning') return;
      this.diagnostic(() => this.phaseDiagnostics.record(attemptId, 'scan-start', 'success'));
      this.scanFeedback.advance('discovery');
      this.clearScanTimer();
      this.scanTimer = setTimeout(() => void this.stopBleScan(), 12000);
    } catch (error) {
      if (this.expectedScanCancellation((error as { code?: string } | null)?.code)
        || this.expectedScanCancellation(this.errorMessage(error, ''))) return;
      if (this.destroyed || this.viewEpoch !== epoch) return;
      this.diagnostic(() => this.phaseDiagnostics.record(attemptId, 'scan-start', 'failure', error));
      this.scanFeedback.fail(error); this.refreshScanRetry();
      this.setError(this.errorMessage(error, 'BLE 扫描启动失败'));
    }
  }

  async stopBleScan(): Promise<void> {
    if (this.unoMode) {
      this.unoAbort?.abort(); await this.unoScan?.catch(() => undefined);
      if (!this.destroyed && this.phase === 'scanning') this.phase = 'idle';
      return;
    }
    this.scanStopRequested = true;
    this.clearScanTimer();
    if (!this.nativeSupported) return;
    try {
      await WiFiProv.stopBleScan();
      this.scanFeedback.end('stopped');
    } catch {
      // A completed native scan can already be stopped when this call arrives.
    }
    if (this.phase === 'scanning') {
      this.phase = 'idle';
      this.statusMessage = this.devices.length
        ? `已发现 ${this.devices.length} 台设备，请选择一台连接`
        : '未发现设备，请确认 ESP32 已进入配网模式';
    }
  }

  async selectBleDevice(device: BleDevice): Promise<void> {
    if (this.destroyed || this.gattCloseFailed || this.isConnecting || this.isProvisioning || this.scanningNetworks
      || this.sessionReady || this.softApSession || this.openingDevice) return;
    this.phase = 'selecting';
    this.statusMessage = `正在选择 ${device.name}…`;
    try {
      await this.runConnection(async () => {
        await this.stopBleScan();
        await this.acquireDiscovery();
        this.gattPreparation = prepareAndroidProvisioningService(device, () => {
          if (this.destroyed) throw new Error('WIFI_PROV_PAGE_CLOSED');
        }).catch(error => {
          if (error instanceof Error && error.message === 'WIFI_PROV_GATT_CLOSE_FAILED') this.gattCloseFailed = true;
          throw error;
        });
        await this.gattPreparation;
        this.selectedDevice = await WiFiProv.selectDevice({ id: device.id, security: this.security });
        if (this.destroyed) throw new Error('WIFI_PROV_PAGE_CLOSED');
        await this.connectSession();
      });
    } catch (error) {
      this.setError(this.errorMessage(error, '选择配网设备失败'));
    }
  }

  async connectSoftAp(): Promise<void> {
    if (this.destroyed || this.isConnecting || this.isScanning || this.isProvisioning
      || this.scanningNetworks || this.sessionReady || this.softApSession || this.openingDevice) return;
    if (!this.deviceName.trim()) {
      await this.showToast('请输入 ESP32 临时热点名称');
      return;
    }
    const creation: Readonly<DeviceOptions> = Object.freeze({
      name: this.deviceName.trim(), transport: 'softap', security: this.security,
      softApPassword: this.softApPassword || undefined,
    });
    try {
      await this.ensurePermissions();
      await this.acquireDiscovery();
      this.phase = 'selecting';
      this.statusMessage = '正在创建 SoftAP 配网设备…';
      await this.runConnection(async () => {
        this.selectedDevice = await WiFiProv.createDevice({ ...creation });
        if (this.destroyed) throw new Error('WIFI_PROV_PAGE_CLOSED');
        this.softApCreation = creation;
        await this.connectSession(creation);
      });
    } catch (error) {
      this.setError(this.errorMessage(error, 'SoftAP 连接失败'));
    }
  }

  async scanWifiNetworks(): Promise<void> {
    if (!this.canScanWifiNetworks) return;
    this.scanningNetworks = true;
    this.statusMessage = '正在让 ESP32 扫描附近 Wi-Fi…';
    try {
      const scan = this.networkScan = WiFiProv.scanWifiNetworks();
      const response = await scan;
      if (this.destroyed) return;
      this.networks = [...response.networks].sort((a, b) => b.rssi - a.rssi);
      this.statusMessage = this.networks.length
        ? `ESP32 发现 ${this.networks.length} 个 Wi-Fi 网络`
        : 'ESP32 未返回 Wi-Fi 列表，也可以手动输入 SSID';
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === 'WIFIPROV_RPC_TIMEOUT' || code === 'WIFIPROV_RPC_UNKNOWN'
        || code === 'WIFIPROV_SCOPE_QUARANTINED' || code === 'PROVISIONING_RESULT_UNKNOWN') {
        // Promise rejection does not establish that the native scan released its session.
        this.wifiScanUncertain = true;
        this.setError('Wi-Fi 扫描状态尚未确认，请退出配网页重新开始；不会继续发送配置。');
        return;
      }
      this.statusMessage = '设备不支持 Wi-Fi 扫描，请手动输入 SSID';
      await this.showToast(this.errorMessage(error, this.statusMessage));
    } finally {
      this.networkScan = undefined;
      this.scanningNetworks = false;
      if (!this.destroyed) this.cdr.detectChanges();
    }
  }

  selectNetwork(network: WifiNetwork): void {
    if (!this.canScanWifiNetworks) return;
    this.ssid = network.ssid;
  }

  async provision(): Promise<void> {
    if (this.unoMode) return this.provisionUno();
    if (!this.canProvision) return;
    this.provisioningPending = true;
    this.phase = 'provisioning';
    this.progress = 10;
    this.result = undefined;
    this.statusMessage = '正在建立安全会话…';

    try {
      this.persistNetwork();
      if (Capacitor.getPlatform() === 'android' && this.selectedDevice?.transport === 'softap') {
        this.softApGatewayAuthority = this.currentAccount().authority;
        this.softApSession = new SoftApNetworkSession({
          session: WiFiProv, transport: this.provisioningTransport,
          target: { id: this.selectedDevice.id ?? '', name: this.selectedDevice.name, security: this.selectedDevice.security },
          creation: this.softApCreation!,
          account: () => this.currentAccount(), onPhase: phase => this.softApPhase(phase),
        });
      }
      const work = this.installIdentityAndNetwork();
      this.provisioningWork = work;
      let result: ProvisionResult;
      try { result = await work; }
      finally { if (this.provisioningWork === work) this.provisioningWork = undefined; }
      this.result = result;
      await this.closeSoftApSession();
      if (this.destroyed) return;
      if (result.success) {
        this.phase = 'success';
        this.progress = 100;
        this.statusMessage = '设备身份与 Wi-Fi 已写入，正在等待云端上线';
        await this.openProvisionedDevice();
      } else {
        this.setError('设备未能连接到目标 Wi-Fi，请检查密码后重试');
      }
    } catch (error) {
      this.provisionError(error, 'Wi-Fi 配置失败');
    } finally {
      try { await this.closeSoftApSession(); }
      catch (error) { this.provisionError(error, '设备热点连接未释放'); }
      this.provisioningPending = false;
      if (!this.destroyed) this.cdr.detectChanges();
    }
  }

  private provisionError(error: unknown, fallback: string): void {
    if (this.destroyed) return;
    if (!this.result?.success) { this.setError(this.errorMessage(error, fallback)); return; }
    this.phase = 'success';
    this.progress = 100;
    this.statusMessage = `设备 Wi-Fi 已配置，暂未打开设备。请重试进入设备。${this.errorMessage(error, fallback)}`;
  }

  private async installIdentityAndNetwork(): Promise<ProvisionResult> {
    await this.installBlinkerIdentity();
    this.progress = 28;
    this.statusMessage = '设备身份已写入，正在发送 Wi-Fi 凭据…';
    const configure = () => this.accountStep(() => WiFiProv.provision({
      ssid: this.ssid.trim(), password: this.password || undefined,
    }));
    return this.softApSession ? this.softApSession.configure(configure) : configure();
  }

  private softApPhase(phase: SoftApWindowPhase): void {
    if (this.destroyed || this.phase !== 'provisioning') return;
    const messages: Partial<Record<SoftApWindowPhase, string>> = {
      disconnecting: '正在退出设备热点…',
      'waiting-gateway': '正在恢复服务器连接…',
      cloud: '正在核对服务器认领记录…',
      reconnecting: '正在重新连接设备热点…',
      revalidating: '正在核对设备身份…',
      configuring: '正在发送 Wi-Fi 配置…',
      releasing: '正在释放设备热点连接…',
    };
    if (messages[phase]) this.statusMessage = messages[phase]!;
    this.cdr.detectChanges();
  }

  private async closeSoftApSession(): Promise<void> {
    const session = this.softApSession;
    if (!session) return;
    await session.close();
    if (this.softApSession === session) {
      this.softApSession = undefined;
      this.softApCreation = undefined;
      this.selectedDevice = undefined;
      this.networks = [];
    }
  }

  async startOver(): Promise<void> {
    if (this.destroyed || this.isProvisioning || this.isConnecting || this.scanningNetworks || this.openingDevice) return;
    if (this.unoMode) {
      if (this.unoCloseUncertain) { this.setError('蓝牙连接释放尚未确认，请退出 App 后核对设备'); return; }
      this.clearUnoSelection(); this.unoTargets = []; this.unoSaved = false; this.unoConsumed = false;
      this.phase = 'idle'; this.progress = 0;
      this.statusMessage = '请在 UNO 上重新开启配网，再扫描选择设备';
      return;
    }
    const completed = this.phase === 'success';
    this.clearScanTimer();
    if (this.nativeSupported) {
      try {
        if (this.pluginReleaseFailed) await this.releasePlugin(true);
        await this.closeSoftApSession();
        await WiFiProv.stopBleScan();
        await WiFiProv.clearState();
        this.wifiScanUncertain = false;
      } catch (error) {
        this.setError(this.errorMessage(error, '配网连接尚未释放，请重试'));
        return;
      }
    }
    this.selectedDevice = undefined;
    this.devices = [];
    this.networks = [];
    this.result = undefined;
    this.softApCreation = undefined;
    this.progress = 0;
    this.phase = 'idle';
    this.statusMessage = '选择配网方式并连接处于配网模式的 ESP32';
    if (completed) this.clearAllocation();
  }

  toggleRemember(): void {
    this.rememberNetwork = !this.rememberNetwork;
    this.persistNetwork();
  }

  signalBars(rssi?: number): string {
    if (rssi === undefined) return 'fa-light fa-signal-bars-weak';
    if (rssi >= -55) return 'fa-light fa-signal-bars';
    if (rssi >= -72) return 'fa-light fa-signal-bars-fair';
    return 'fa-light fa-signal-bars-weak';
  }

  wifiSecurityLabel(security: number | string): string {
    const value = String(security).toLowerCase();
    return value === '0' || value.includes('open') ? '开放' : '加密';
  }

  private async connectSession(creation?: Readonly<DeviceOptions>): Promise<void> {
    this.phase = 'connecting';
    this.statusMessage = '正在建立安全配网会话…';
    const listening = await this.registerNativeDiagnosticListener();
    if (this.destroyed) throw new Error('WIFI_PROV_PAGE_CLOSED');
    let owner: typeof this.diagnosticOwner;
    if (listening) {
      try {
        const operationId = crypto.randomUUID(), attemptId = this.phaseDiagnostics.begin();
        if (attemptId && this.nativePhase.bind(operationId, attemptId)) {
          owner = { operationId, attemptId, epoch: this.viewEpoch }; this.diagnosticOwner = owner;
        }
      } catch { /* UUID/diagnostic failure leaves normal options unchanged. */ }
    }
    const options = { softApPassword: creation?.softApPassword, ...(owner ? { operationId: owner.operationId } : {}) };
    try {
      this.selectedDevice = await WiFiProv.connect(options);
      if (owner && this.diagnosticOwner === owner && this.viewEpoch === owner.epoch) this.diagnostic(() => this.phaseDiagnostics.record(owner.attemptId, 'connect', 'success'));
    } catch (error) {
      if (owner && this.diagnosticOwner === owner && this.viewEpoch === owner.epoch) this.diagnostic(() => this.phaseDiagnostics.record(owner.attemptId, 'connect', 'failure', error));
      throw error;
    } finally {
      if (owner) {
        this.diagnostic(() => this.nativePhase.retireOwned(owner.operationId));
        if (this.diagnosticOwner === owner) { this.diagnostic(() => this.phaseDiagnostics.retire()); this.diagnosticOwner = undefined; }
      }
    }
    if (this.destroyed) throw new Error('WIFI_PROV_PAGE_CLOSED');
    this.phase = 'ready';
    this.statusMessage = '设备已连接，可以选择目标 Wi-Fi';
  }

  private async runConnection(work: () => Promise<void>): Promise<void> {
    const pending = work();
    this.connectionStarting = pending;
    try { await pending; }
    finally { if (this.connectionStarting === pending) this.connectionStarting = undefined; }
    if (!this.destroyed && this.sessionReady && this.phase === 'ready') await this.scanWifiNetworks();
  }

  private currentAccount(): DeviceV2AccountContext {
    if (this.destroyed) throw new Error('配网页面已关闭');
    this.accountContext ??= captureDeviceV2AccountContext(this.dataService, API.BASE_URL);
    try { assertDeviceV2AccountContext(this.dataService, this.accountContext); }
    catch (error) { this.retirePhaseDiagnostics(); throw error; }
    return this.accountContext;
  }

  private checkAccount(expected: DeviceV2AccountContext): void {
    try {
      if (this.destroyed || this.accountContext !== expected) throw new Error('配网事务已结束');
      assertDeviceV2AccountContext(this.dataService, expected);
    } catch (error) { this.retirePhaseDiagnostics(); throw error; }
  }

  private async accountStep<T>(work: () => Promise<T>): Promise<T> {
    const expected = this.currentAccount();
    const value = await work();
    this.checkAccount(expected);
    return value;
  }

  private adminCoordinator(): WiFiProvAdmin {
    const expected = this.currentAccount();
    return new WiFiProvAdmin(this.controllerCredentials, this.provisioningManagement,
      this.identityTransport, () => this.checkAccount(expected));
  }

  private async installBlinkerIdentity(): Promise<void> {
    const admin = this.adminCoordinator();
    const info = decodeBlinkerConfigInfo(await this.accountStep(() => this.identityTransport.request(
      BLINKER_CONFIG_ENDPOINT,
      encodeBlinkerConfigInfoRequest(),
    )));
    let allocation = this.allocation;
    if (allocation && !sameBytes(allocation.deviceInstanceId, info.deviceInstanceId)) {
      throw new Error('当前配网事务属于另一台设备，请重新开始');
    }
    if (!allocation && !this.reconfiguring) {
      const expected = this.currentAccount();
      await new WiFiProvRetirement(this.allocationStore, this.controllerCredentials,
        this.provisioningManagement, () => this.checkAccount(expected)).recoverRemoved(info, async () => {
        const alert = await this.alertController.create({ header: '原设备已移除',
          message: '服务器已确认原设备被移除，当前设备接入信息也已重置。是否清理本机对应配网记录并重新添加？不会恢复旧设备或旧权限。',
          buttons: [{ text: '取消', role: 'cancel' }, { text: '清理并重新添加', role: 'confirm' }] });
        await alert.present();
        return (await alert.onDidDismiss()).role === 'confirm';
      });
    }
    if (allocation?.deviceKey === '') {
      if (!info.hasDeviceKey || (allocation.preserveAccess
        && (!info.hasAccessState || allocation.accessEpoch !== info.accessEpoch))) {
        throw new Error('设备接入根已变化，请停止当前配网事务');
      }
      return; // Confirmed identity: retry WiFi only, never Bootstrap again.
    }
    if (!allocation && info.supportsAccessBootstrap) {
      let checkpointId = this.reconfigureContext?.logicalDeviceId;
      const pendingId = (await this.accountStep(() => this.allocationStore.load(info.deviceInstanceId)))?.context?.logicalDeviceId;
      if (pendingId && checkpointId && pendingId !== checkpointId) throw new Error('WIFIPROV_ALLOCATION_CONFLICT');
      if (!checkpointId && info.hasAccessState) {
        // One physical instance may have retired test/reset identities. A live
        // root belongs to the current account-resolved device, not the first
        // cached WiFiProv record sharing its instance. Empty-root pending
        // recovery and explicit reconfiguration retain their original fences.
        const resolved = (await this.accountStep(() => this.provisioningManagement.resolveDeviceInstanceV2(
          info.deviceInstanceId,
        ))).data.device;
        // Bootstrap can precede the first cloud session/instance association.
        // A complete installed root may use the coordinator's unique native checkpoint;
        // lookup failures, ambiguous records and root/context mismatches still fail closed.
        if (!resolved && !info.hasDeviceKey) {
          throw new Error('设备已有接入身份，但当前账号没有对应记录；请恢复原账号或重置设备');
        }
        if (resolved && pendingId && resolved.logicalDeviceId !== pendingId) throw new Error('WIFIPROV_ALLOCATION_CONFLICT');
        checkpointId = resolved?.logicalDeviceId ?? pendingId;
      }
      checkpointId ??= pendingId;
      const recovered = await admin.resume(info, checkpointId);
      if (recovered) {
        this.rememberIdentity(recovered, info);
        return;
      }
      if (info.hasAccessState && !checkpointId) {
        throw new Error('设备已有接入身份，但当前账号没有对应记录；请恢复原账号或重置设备');
      }
    }
    if (!allocation && this.reconfiguring && info.hasDeviceKey) {
      this.allocation = await this.resumeExistingIdentity(info);
      return;
    }
    if (!allocation) {
      if (info.hasAccessState) {
        if (this.reconfiguring) {
          throw new Error(
            '设备接入权限仍存在但 DeviceKey 已清除；请完成接入重置后重试',
          );
        }
        allocation = await this.enableCloudForExistingBleDevice(info);
        this.allocation = allocation;
      } else if (info.hasDeviceKey) {
        throw new Error(this.reconfiguring
          ? '设备身份状态与重新配网上下文不一致，请返回设备页面重试'
          : '设备已有身份，请从原设备页面发起重新配网');
      } else {
        if (!this.reconfigureContext) {
          const resolved = (await this.accountStep(() => this.provisioningManagement.resolveDeviceInstanceV2(
            info.deviceInstanceId,
          ))).data.device;
          if (resolved) {
            const confirmed = await this.accountStep(() => this.confirmExistingDevice(resolved.name, false));
            if (!confirmed) throw new Error('已取消覆盖原设备的重新配网');
            if (!resolved.credentialVersion || !resolved.locator) {
              throw new Error('原设备尚无云凭据，请先通过原设备的 BLE 接入记录恢复');
            }
            this.reconfigureContext = {
              logicalDeviceId: resolved.logicalDeviceId,
              credentialVersion: resolved.credentialVersion,
              locator: resolved.locator,
            };
            this.blinkerDeviceName = resolved.name;
          }
        }
        if (this.reconfigureContext && info.supportsAccessBootstrap) {
          this.rememberIdentity(await admin.reconfigure(this.reconfigureContext, info), info);
          return;
        }
        const identity = this.reconfigureContext
          ? (await this.accountStep(() => this.provisioningManagement.rotateDeviceKeyV2(
              this.reconfigureContext!,
              this.rotationRequestId(),
            ))).data
          : await this.createDeviceIdentity(info.deviceInstanceId);
        if (this.reconfigureContext) {
          this.reconfigureContext = {
            logicalDeviceId: identity.logicalDeviceId,
            credentialVersion: identity.credentialVersion,
            locator: identity.locator,
          };
        }
        const base = {
          logicalDeviceId: identity.logicalDeviceId,
          deviceKey: identity.deviceKey,
          deviceInstanceId: info.deviceInstanceId.slice(),
          accessEpoch: 1,
          preserveAccess: false as const,
        };
        allocation = info.supportsAccessBootstrap
          ? {
              ...base,
              directBootstrap: true,
              credentialVersion: identity.credentialVersion,
              locator: identity.locator,
            }
          : {
              ...base,
              credentialStored: true,
            };
        this.allocation = allocation;
      }
    }

    if (isBootstrapAllocation(allocation)) {
      await admin.install(allocation, info);
      this.allocation = { logicalDeviceId: allocation.logicalDeviceId, deviceKey: '',
        deviceInstanceId: allocation.deviceInstanceId, accessEpoch: allocation.accessEpoch,
        preserveAccess: true, credentialStored: true };
      return;
    }
    const configured = await this.accountStep(() => configureBlinkerAccess(
      this.identityTransport,
      allocation.deviceKey,
      undefined,
      info,
    ));
    // A Cloud-only product must not inherit old local Direct credentials.
    if (!allocation.preserveAccess && configured.operation === BlinkerConfigOperation.Install) {
      await this.accountStep(() => this.controllerCredentials.remove(allocation.logicalDeviceId));
    }
    this.allocation = { ...allocation, deviceKey: '' };
  }

  private rememberIdentity(identity: WiFiProvIdentity, info: BlinkerConfigInfo): void {
    this.reconfigureContext = { logicalDeviceId: identity.logicalDeviceId,
      credentialVersion: identity.credentialVersion, locator: identity.locator };
    this.allocation = { logicalDeviceId: identity.logicalDeviceId, deviceKey: '',
      deviceInstanceId: info.deviceInstanceId.slice(), accessEpoch: identity.accessEpoch,
      preserveAccess: true, credentialStored: true };
  }

  private async resumeExistingIdentity(
    info: BlinkerConfigInfo,
  ): Promise<DeviceAllocation> {
    const expected = this.reconfigureContext!;
    const resolved = (await this.accountStep(() => this.provisioningManagement.resolveDeviceInstanceV2(
      info.deviceInstanceId,
    ))).data.device;
    if (!resolved
      || resolved.logicalDeviceId !== expected.logicalDeviceId
      || resolved.credentialVersion !== expected.credentialVersion
      || resolved.locator !== expected.locator) {
      throw new Error('扫描到的设备不是当前重新配网的原设备');
    }

    if (info.hasAccessState) {
      const account = this.currentAccount();
      const credential = await this.controllerCredentials.load(expected.logicalDeviceId);
      if (!credential) {
        throw new Error('本机缺少该设备的 BLE 控制凭据；请先恢复控制权或执行接入重置');
      }
      try {
        this.checkAccount(account);
        if (credential.state !== 'active'
          || !sameBytes(credential.deviceInstanceId, info.deviceInstanceId)
          || credential.accessEpoch !== info.accessEpoch) {
          throw new Error('本机 BLE 控制凭据与设备身份不一致；请先恢复控制权或执行接入重置');
        }
      } finally {
        clearBleControllerCredentialSecrets(credential);
      }
    }

    this.blinkerDeviceName = resolved.name;
    const allocation = {
      logicalDeviceId: resolved.logicalDeviceId,
      deviceKey: '',
      deviceInstanceId: info.deviceInstanceId.slice(),
      accessEpoch: info.accessEpoch,
      credentialStored: true as const,
    };
    return info.hasAccessState
      ? { ...allocation, preserveAccess: true }
      : { ...allocation, preserveAccess: false };
  }

  private async enableCloudForExistingBleDevice(
    info: BlinkerConfigInfo,
  ): Promise<DeviceAllocation> {
    const resolved = (await this.accountStep(() => this.provisioningManagement.resolveDeviceInstanceV2(
      info.deviceInstanceId,
    ))).data.device;
    if (!resolved) {
      throw new Error('设备已有 BLE 身份，但当前账号没有对应接入记录；请恢复原账号或重置设备');
    }
    const account = this.currentAccount();
    const credential = await this.controllerCredentials.load(resolved.logicalDeviceId);
    if (!credential) {
      throw new Error('本机缺少该设备的 BLE 控制凭据；请先恢复控制权或重置设备');
    }
    try {
      this.checkAccount(account);
      if (credential.state !== 'active'
        || !sameBytes(credential.deviceInstanceId, info.deviceInstanceId)
        || credential.accessEpoch !== info.accessEpoch) {
        throw new Error('本机 BLE 控制凭据与设备身份不一致；请先恢复控制权或重置设备');
      }
    } finally {
      clearBleControllerCredentialSecrets(credential);
    }
    if (!await this.accountStep(() => this.confirmExistingDevice(resolved.name, true))) {
      throw new Error('已取消为原 BLE 设备启用 Wi-Fi');
    }
    this.blinkerDeviceName = resolved.name;
    const identity = (await this.accountStep(() => this.provisioningManagement.enableDeviceCloudV2(
      info.deviceInstanceId,
    ))).data;
    return {
      logicalDeviceId: identity.logicalDeviceId,
      deviceKey: identity.deviceKey,
      deviceInstanceId: info.deviceInstanceId.slice(),
      accessEpoch: info.accessEpoch,
      preserveAccess: true,
      credentialStored: true,
    };
  }

  private async createDeviceIdentity(instance: Uint8Array): Promise<DeviceKeyContext & { deviceKey: string }> {
    const expected = this.currentAccount();
    return new WiFiProvAllocation(this.allocationStore, this.provisioningManagement, () => this.checkAccount(expected))
      .create(instance, this.blinkerDeviceName);
  }

  private rotationRequestId(): string {
    // Cloud-only rotation is separate from the durable first-allocation journal.
    this.rotationIdempotencyKey ||= `wifiprov-${hex(randomBytes(16))}`;
    return this.rotationIdempotencyKey;
  }

  private async confirmExistingDevice(name: string, preserveAccess: boolean): Promise<boolean> {
    const alert = await this.alertController.create({
      header: '发现已添加的设备',
      message: preserveAccess
        ? `“${name}”已属于当前账号。继续会保留原控制页面和 BLE 控制权，并为它启用 Wi-Fi。`
        : `“${name}”已属于当前账号。继续会保留原控制页面并更新网络与接入凭据。`,
      buttons: [
        { text: '取消', role: 'cancel' },
        { text: '继续重新配置', role: 'confirm' },
      ],
    });
    await alert.present();
    return (await alert.onDidDismiss()).role === 'confirm';
  }

  private clearAllocation(): void {
    if (this.allocation) this.allocation.deviceKey = '';
    this.allocation = undefined;
    this.rotationIdempotencyKey = '';
    this.accountContext = undefined;
  }

  private async loadUnoHandoff(): Promise<boolean> {
    const query = this.route.snapshot.queryParamMap;
    const id = query.get('unoDeviceId');
    this.unoHandoffId = '';
    if (id === null) return true;
    this.unoMode = false;
    this.unoLogicalDeviceId = '';
    const epoch = this.viewEpoch;
    let credential: BleControllerCredential | undefined;
    try {
      if (query.getAll('unoDeviceId').length !== 1 || !isLogicalDeviceReferenceId(id)
        || query.get('mode') === 'reconfigure' || !(this.dataService.device?.list ?? []).includes(id)
        || !this.unoOwnedDevice(id)) throw Error('UNO_OWNER_REQUIRED');
      const account = this.currentAccount(), scope = this.controllerCredentials.captureScope(id);
      credential = await this.controllerCredentials.load(id);
      if (this.destroyed || this.disposed || epoch !== this.viewEpoch) return false;
      scope(); this.checkAccount(account);
      const currentQuery = this.route.snapshot.queryParamMap;
      if (currentQuery.get('unoDeviceId') !== id || currentQuery.getAll('unoDeviceId').length !== 1
        || currentQuery.get('mode') === 'reconfigure'
        || !(this.dataService.device?.list ?? []).includes(id) || !this.unoOwnedDevice(id)) throw Error('UNO_OWNER_CHANGED');
      if (!credential || credential.logicalDeviceId !== id || credential.state !== 'active'
        || credential.permissions !== 15 || credential.keyRotation || credential.accessEpoch <= 0
        || credential.credentialVersion <= 0) throw Error('UNO_INSTALLED_ADMIN_REQUIRED');
      this.unoHandoffId = id;
      this.setUnoMode();
      return this.unoMode && this.unoLogicalDeviceId === id;
    } catch {
      if (!this.destroyed && !this.disposed && epoch === this.viewEpoch)
        this.setError('无法使用此 UNO 的本地管理员授权，请返回当前账号设备页面重试');
      return false;
    } finally {
      if (credential) clearBleControllerCredentialSecrets(credential);
    }
  }

  private loadReconfigureContext(): boolean {
    if (this.route.snapshot.queryParamMap.get('mode') !== 'reconfigure') return true;
    const logicalDeviceId = this.route.snapshot.queryParamMap.get('logicalDeviceId') ?? '';
    const device = this.dataService.getDevice(logicalDeviceId) as
      | (Partial<DeviceKeyContext> & { config?: { customName?: string; isShared?: boolean } })
      | undefined;
    if (!device || device.config?.isShared || device.logicalDeviceId !== logicalDeviceId
      || !Number.isSafeInteger(device.credentialVersion) || (device.credentialVersion ?? 0) < 1
      || typeof device.locator !== 'string' || !device.locator) {
      this.setError('无法读取原设备的重新配网上下文，请返回设备页面重试');
      return false;
    }
    this.reconfigureContext = {
      logicalDeviceId,
      credentialVersion: device.credentialVersion!,
      locator: device.locator,
    };
    this.blinkerDeviceName = device.config?.customName?.trim() || this.blinkerDeviceName;
    this.statusMessage = '请确认原设备已重置网络并进入配网模式，再扫描 BLINKER_ 配网设备';
    return true;
  }

  async openProvisionedDevice(): Promise<void> {
    if (this.destroyed || this.openingDevice) return;
    this.openingDevice = true;
    try { await this.openProvisionedDeviceNow(); }
    catch (error) { this.provisionError(error, '暂时无法打开设备'); }
    finally {
      this.openingDevice = false;
      if (!this.destroyed) this.cdr.detectChanges();
    }
  }

  private async openProvisionedDeviceNow(): Promise<void> {
    const logicalDeviceId = this.allocation?.logicalDeviceId;
    if (!logicalDeviceId) return;
    const expected = this.currentAccount();
    await this.releasePlugin(true);
    if (this.destroyed) return;
    this.checkAccount(expected);
    if (this.softApGatewayAuthority) {
      const recovery = this.gatewayRecovery = new AbortController();
      try {
        await this.accountStep(() => waitForSoftApGateway(this.softApGatewayAuthority!, recovery.signal));
        this.softApGatewayAuthority = undefined;
      } finally { if (this.gatewayRecovery === recovery) this.gatewayRecovery = undefined; }
    }
    const loaded = await this.userService.getAllInfo().catch(() => false);
    if (this.destroyed) return;
    this.checkAccount(expected);
    if (!loaded && !this.dataService.getDevice(logicalDeviceId)) {
      this.statusMessage = '设备已写入 Wi-Fi；设备列表刷新失败，请重试进入设备';
      return;
    }
    // Bootstrap precedes WiFi/cloud association. Keep the exact recovery ID
    // until the server can resolve it; cleanup failure must not strand a configured device.
    try {
      const instance = this.allocation!.deviceInstanceId;
      const pending = await this.accountStep(() => this.allocationStore.load(instance));
      if (pending?.context?.logicalDeviceId === logicalDeviceId) {
        const resolved = (await this.accountStep(() => this.deviceManagement.resolveDeviceInstanceV2(instance))).data.device;
        if (resolved?.logicalDeviceId === logicalDeviceId) {
          await this.accountStep(() => this.allocationStore.complete(instance, logicalDeviceId));
        }
      }
    } catch { this.checkAccount(expected); } // Retain the journal; never replay CREATE/Bootstrap here.
    void this.deviceUi.startDirectHandoff(logicalDeviceId);
    await this.navController.navigateRoot(`/device/${encodeURIComponent(logicalDeviceId)}`);
  }

  private async ensurePermissions(): Promise<void> {
    this.phase = 'permissions';
    this.statusMessage = '正在申请蓝牙与附近设备权限…';
    const permissions = await WiFiProv.requestPermissions();
    const denied = Object.values(permissions).some(
      (state) => state === 'denied'
    );
    if (denied)
      throw new Error('配网权限被拒绝，请在系统设置中允许蓝牙与附近设备权限');
  }

  private async bindPluginEvents(): Promise<void> {
    const epoch = this.viewEpoch;
    const current = () => !this.destroyed && !this.disposed && this.viewEpoch === epoch;
    const own = async (pending: Promise<PluginListenerHandle>) => {
      const handle = await pending;
      if (!current()) { await handle.remove(); return; }
      this.listeners.push(handle);
    };
    try {
      await own(
        WiFiProv.addListener('bleScanResult', (device) => {
          if (!current()) return;
          if (this.isScanning) this.scanFeedback.firstResult();
          this.zone.run(() => this.upsertDevice(device));
        })
      );
      await own(
        WiFiProv.addListener('bleScanState', (event) => {
          if (!current()) return;
          if (event.state === 'failed' && this.expectedScanCancellation(event.message)) return;
          this.zone.run(() => {
            if (event.state !== 'started' && this.phase === 'scanning') {
              if (event.state === 'failed') { this.scanFeedback.fail(event.message); this.refreshScanRetry(); }
              else this.scanFeedback.end('completed');
              this.phase = 'idle';
              this.statusMessage = this.devices.length
                ? `已发现 ${this.devices.length} 台设备，请选择一台连接`
                : event.message || '扫描已结束，未发现设备';
            }
          });
        })
      );
      await own(
        WiFiProv.addListener('connectionState', (event) => {
          if (!current()) return;
          this.zone.run(() => {
            if (this.destroyed) return;
            if (event.state === 'disconnected' && this.softApSession?.switchingNetworks) return;
            if (event.device) this.selectedDevice = event.device;
            if (event.state === 'failed')
              this.setError(event.message || '配网会话连接失败');
            if (
              event.state === 'disconnected' &&
              !this.isProvisioning &&
              this.phase !== 'success' &&
              this.phase !== 'error'
            ) {
              this.selectedDevice = undefined;
              this.phase = 'idle';
              this.statusMessage = '设备连接已断开';
            }
          });
        })
      );
      await own(
        WiFiProv.addListener('provisioningProgress', (event) => {
          if (!current()) return;
          this.zone.run(() => {
            const states: Record<
              typeof event.step,
              { progress: number; message: string }
            > = {
              session: { progress: 18, message: '安全会话已建立' },
              'config-sent': { progress: 42, message: 'Wi-Fi 凭据已发送' },
              'config-applied': {
                progress: 68,
                message: '设备正在应用网络配置',
              },
              'checking-connection': {
                progress: 86,
                message: '正在检查 ESP32 联网状态',
              },
              success: { progress: 100, message: 'ESP32 已成功连接 Wi-Fi' },
              failed: { progress: 100, message: 'ESP32 连接 Wi-Fi 失败' },
            };
            this.progress = states[event.step].progress;
            this.statusMessage = event.message || states[event.step].message;
          });
        })
      );
      await own(
        WiFiProv.addListener('error', (event) => {
          if (!current()) return;
          if (event.operation === 'startBleScan' && this.expectedScanCancellation(event.message)) return;
          if (event.operation === 'startBleScan') {
            // Anonymous discovery failure is not a result for a newer connect.
            if (!this.isScanning) return;
            this.scanFeedback.fail(event.message); this.refreshScanRetry();
          }
          this.zone.run(() =>
            this.setError(event.message || `${event.operation} 操作失败`)
          );
        })
      );
    } catch (error) {
      this.setError(
        this.errorMessage(error, '无法初始化 Wi-Fi Provisioning 插件')
      );
    }
  }

  private upsertDevice(device: BleDevice): void {
    const index = this.devices.findIndex((item) => item.id === device.id);
    const next = [...this.devices];
    if (index >= 0) next[index] = { ...next[index], ...device };
    else next.push(device);
    this.devices = next.sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
  }

  private setError(message: string): void {
    this.phase = 'error';
    this.statusMessage = message;
    if (!this.destroyed) this.cdr.detectChanges();
  }

  private expectedScanCancellation(message?: string): boolean {
    // A late acknowledgement of our own stop must not replace the connection state.
    return this.scanStopRequested && message === 'BLE_SCAN_CANCELLED';
  }

  private persistNetwork(): void {
    if (!this.rememberNetwork) {
      localStorage.removeItem('wifiProvNetwork');
      return;
    }
    const data: SavedNetwork = {
      ssid: this.ssid,
      password: this.password,
      remember: true,
    };
    localStorage.setItem('wifiProvNetwork', JSON.stringify(data));
  }

  private restoreNetwork(): void {
    try {
      const raw = localStorage.getItem('wifiProvNetwork');
      if (!raw) return;
      const data = JSON.parse(raw) as SavedNetwork;
      if (!data.remember) return;
      this.ssid = data.ssid || '';
      this.password = data.password || '';
      this.rememberNetwork = true;
    } catch {
      localStorage.removeItem('wifiProvNetwork');
    }
  }

  private clearScanTimer(): void {
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = undefined;
  }

  private releasePlugin(retryCleanup = false): Promise<void> {
    if (!this.nativeSupported) return Promise.resolve();
    if (retryCleanup && this.pluginReleaseFailed) {
      this.pluginRelease = undefined;
      this.pluginReleaseFailed = false;
    }
    if (!this.pluginRelease) this.pluginRelease = this.releasePluginNow().catch(error => {
      this.pluginReleaseFailed = true;
      throw error;
    });
    return this.pluginRelease;
  }

  private async acquireDiscovery(): Promise<void> {
    if (this.unoCloseUncertain) throw Error('UNO_CLOSE_UNKNOWN');
    if (this.destroyed) throw new Error('配网页面已关闭');
    if (this.gattCloseFailed) throw new Error('WIFI_PROV_GATT_CLOSE_FAILED');
    if (this.pluginRelease) {
      await this.pluginRelease;
      if (this.destroyed) throw new Error('配网页面已关闭');
      this.pluginRelease = undefined;
      await this.bindPluginEvents();
    }
    const lease = this.discoveryLease ??= bleScanner.acquireExclusive();
    try { await lease; }
    catch (error) { if (this.discoveryLease === lease) this.discoveryLease = undefined; throw error; }
    if (this.destroyed) throw new Error('配网页面已关闭');
  }

  private async releasePluginNow(): Promise<void> {
    this.unoAbort?.abort();
    await this.unoScan?.catch(() => undefined);
    await this.unoWork?.catch(() => undefined);
    this.clearUnoSelection();
    if (this.unoCloseUncertain) throw Error('UNO_CLOSE_UNKNOWN');
    this.retirePhaseDiagnostics();
    this.diagnosticOwner = undefined;
    await this.nativeDiagnosticRegistration?.catch(() => undefined);
    // A late SDK start must finish before native close and lease release.
    await this.discoveryStarting?.catch(() => undefined);
    await this.gattPreparation?.catch(() => undefined);
    await this.connectionStarting?.catch(() => undefined);
    await this.networkScan?.catch(() => undefined);
    await this.provisioningWork?.catch(() => undefined);
    await this.closeSoftApSession();
    this.scanStopRequested = true;
    const results = await Promise.allSettled([WiFiProv.stopBleScan(), WiFiProv.clearState()]);
    await Promise.allSettled(
      this.listeners.map((listener) => listener.remove())
    );
    this.listeners = this.listeners.filter(handle => this.nativeDiagnosticHandles.has(handle));
    this.nativeDiagnosticListenerEpoch = undefined;
    const release = await this.discoveryLease?.catch(() => undefined);
    // An uncertain native close must not let Presence/Direct start over it.
    if (this.gattCloseFailed || this.nativeDiagnosticHandles.size || results.some(result => result.status === 'rejected')) throw new Error('BLE_SCAN_CLOSE_FAILED');
    this.wifiScanUncertain = false;
    this.softApCreation = undefined;
    release?.();
    this.discoveryLease = undefined;
  }

  private errorMessage(error: unknown, fallback: string): string {
    if (error instanceof Error && error.message) {
      if (error.message === 'WIFI_PROV_DIRECT_CONTROL_SERVICE') {
        return '当前为蓝牙直连控制服务，请按设备说明进入配网模式';
      }
      const reasons: Record<string, string> = {
        WIFI_PROV_GATT_SERVICE_MISSING: '手机未找到设备的配网服务，请确认设备仍处于配网模式。',
        WIFI_PROV_GATT_CLOSE_FAILED: '蓝牙预检连接尚未确认释放，已停止后续配网；请关闭测试 APP 后重新打开。',
        SOFTAP_GATEWAY_UNREACHABLE: '手机尚未恢复到服务器所在的 Wi-Fi，请连接原网络后重试；已保存认领进度。',
        SOFTAP_INSTANCE_CHANGED: '重新连接后发现不是原设备，已停止写入。请核对热点名称。',
        SOFTAP_ROOT_CHANGED: '设备接入身份发生变化，已停止写入。请返回原设备页面重新核对。',
        SOFTAP_SELECTED_DEVICE_CHANGED: '设备热点会话已变化，请重新连接原设备。',
        SOFTAP_RECONNECT_FAILED: '无法重新连接原设备热点，请确认设备仍处于配网模式。',
        SOFTAP_RELEASE_UNCONFIRMED: '设备热点连接尚未释放，请重新开始以重试清理。',
        SOFTAP_CONFIGURE_FAILED: '设备未能连接目标 Wi-Fi，请检查密码后重新连接设备热点。',
      };
      return reasons[error.message] ? `${error.message} ${reasons[error.message]}` : error.message;
    }
    if (typeof error === 'string' && error) return error;
    return fallback;
  }

  private async showToast(message: string): Promise<void> {
    const toast = await this.toastController.create({
      message,
      duration: 2400,
      position: 'bottom',
    });
    await toast.present();
  }
}

function randomBytes(size: number): Uint8Array {
  const output = new Uint8Array(size);
  globalThis.crypto.getRandomValues(output);
  if (!output.some(value => value !== 0)) output[0] = 1;
  return output;
}

function hex(value: Uint8Array): string {
  return Array.from(value, byte => byte.toString(16).padStart(2, '0')).join('');
}

function isBootstrapAllocation(value: DeviceAllocation): value is BootstrapAllocation {
  return value.preserveAccess === false && 'directBootstrap' in value;
}
