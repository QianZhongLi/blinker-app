import { BleDirectCrypto } from './crypto';
import { CredentialRootReferences, SerializedRootCredential } from './credential-root-references';
import { AccessRegistrationCredentialContext, AccessRegistrationReferencePreparation, validateAccessRegistrationRoot } from './access-registration-contract';
import { RegistrationPresenceBinding, RegistrationPresenceReference, registrationPresenceReference, validateRegistrationPresenceBinding } from './registration-presence-contract';
import { Capacitor } from '@capacitor/core';
import { UnoCompletion, snapshotUnoCompletion } from './uno-completion';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { Subject } from 'rxjs';

import { logicalDevicePeerId } from '../../protocol/device-v2';
import {
  DeviceV2AccountScope,
  DeviceV2AccountScopeProvider,
  deviceV2AccountStoragePrefix,
  validateDeviceV2AccountScope,
} from '../account-scope';
import { base64UrlDecode, base64UrlEncode, sameBytes } from './wire';

const credentialChanges = new Subject<Readonly<{authority: string; accountId: string; logicalDeviceId: string; reason?: 'root_invalidated'}>>();
export const bleControllerCredentialChanges = credentialChanges.asObservable();
const credentialRevisions = new Map<string, number>();
function changed(scope: DeviceV2AccountScope, id: string, reason?: 'root_invalidated') {
  const k = key(scope, id); credentialRevisions.set(k, (credentialRevisions.get(k) ?? 0) + 1);
  credentialChanges.next(Object.freeze({...scope, logicalDeviceId:id, ...(reason ? {reason} : {})}));
}

export type BleControllerCredentialState = 'pending' | 'active';
export type BleControllerCredentialSource = 'enrollment' | 'wifiprov' | 'access-registration';

export interface BlePresenceCredential {
  state: 'current' | 'previous';
  accessEpoch: number;
  version: number;
  key: Uint8Array;
}

// Non-secret recovery journal. The candidate secret stays in this one secure
// credential record; prepared is never a usable Direct credential.
export interface WiFiProvKeyRotation {
  phase: 'prepared' | 'key-ready';
  operationId: string;
  previousContext: { credentialVersion: number; locator: string };
  expectedAdmin?: { controllerId: string; accessEpoch: number };
}

export interface BleControllerCredential {
  presenceWriteCandidate?: BlePresenceCredential;
  rootCredentialRef?: string;
  registrationContext?: AccessRegistrationCredentialContext;
  presenceBinding?: RegistrationPresenceReference;

  unoFirstSetup?:true;
  unoCompletion?:Readonly<UnoCompletion>;
  source?: BleControllerCredentialSource;
  state: BleControllerCredentialState;
  logicalDeviceId: string;
  deviceInstanceId: Uint8Array;
  accessEpoch: number;
  controllerId: Uint8Array;
  controllerSecret: Uint8Array;
  credentialVersion: number;
  permissions: number;
  presenceKeys?: BlePresenceCredential[];
  // WiFiProv recovery metadata only; the DeviceKey is re-revealed by the owner.
  cloudContext?: { credentialVersion: number; locator: string };
  keyRotation?: WiFiProvKeyRotation;
  intentId: Uint8Array;
  commitId: Uint8Array;
  receipt: Uint8Array;
}

export interface BleControllerCredentialStore {
  // Only a live, validated shared-root load can supply this guard. Metadata
  // copied onto an ordinary credential is not registration admission.
  captureAccessRegistrationScope?(credential: BleControllerCredential): () => void;
  activateUno?(credential:BleControllerCredential,check:()=>void):Promise<void>;
  captureScope?(logicalDeviceId: string): () => void;
  subscribeChanges?(logicalDeviceId: string, close: () => void): () => void;
  save(credential: BleControllerCredential): Promise<void>;
  load(logicalDeviceId: string): Promise<BleControllerCredential | undefined>;
  findPending(deviceInstanceId: Uint8Array): Promise<BleControllerCredential | undefined>;
  listPending(): Promise<string[]>;
  replacePresenceKeys(
    logicalDeviceId: string,
    presenceKeys: readonly BlePresenceCredential[],
  ): Promise<void>;
  remove(logicalDeviceId: string): Promise<void>;
}

interface StoredCredential extends SerializedRootCredential {
  presenceWriteCandidate?: { state: 'current' | 'previous'; accessEpoch: number; version: number; key: string };
  rootCredentialRef?: string;
  registrationContext?: AccessRegistrationCredentialContext;
  presenceBinding?: RegistrationPresenceReference;

  unoFirstSetup?:true;
  unoCompletion?:Readonly<UnoCompletion>;
  version: 5 | 6;
  authority: string;
  accountId: string;
  source?: BleControllerCredentialSource;
  state: BleControllerCredentialState;
  logicalDeviceId: string;
  deviceInstanceId: string;
  accessEpoch: number;
  controllerId: string;
  controllerSecret: string;
  credentialVersion: number;
  permissions: number;
  cloudContext?: { credentialVersion: number; locator: string };
  keyRotation?: WiFiProvKeyRotation;
  presenceKeys?: Array<{
    state: 'current' | 'previous';
    accessEpoch: number;
    version: number;
    key: string;
  }>;
  intentId: string;
  commitId: string;
  receipt: string;
}

const credentialWrites=new Map<string,Promise<void>>();
const unknownCredentialWrites=new Set<string>();
function serializeWrite(k:string,work:()=>Promise<void>):Promise<void>{
  const previous=credentialWrites.get(k)??Promise.resolve();
  const next=previous.catch(()=>{}).then(work);credentialWrites.set(k,next);
  void next.finally(()=>{if(credentialWrites.get(k)===next)credentialWrites.delete(k);}).catch(()=>{});return next;
}
async function settledCredentialRead(k:string):Promise<string|null>{
  for(;;){
    await credentialWrites.get(k);if(unknownCredentialWrites.has(k))throw Error('UNO_STORAGE_OWNER_REQUIRED');
    if(credentialWrites.has(k))continue;
    const value=await SecureStorage.getItem(k);
    // A native read begun before activation must not expose its provisional
    // active bytes if a write acquired the queue while getItem was pending.
    if(credentialWrites.has(k)){await credentialWrites.get(k);continue;}
    if(unknownCredentialWrites.has(k))throw Error('UNO_STORAGE_OWNER_REQUIRED');return value;
  }
}
export class CapacitorBleControllerCredentialStore implements BleControllerCredentialStore {
  private readonly registeredCredentials = new WeakMap<BleControllerCredential, () => void>();
  constructor(private readonly scope: DeviceV2AccountScopeProvider) {}

  captureAccessRegistrationScope(credential: BleControllerCredential): () => void {
    const check = this.registeredCredentials.get(credential);
    if (!check) throw Error('BLE_DIRECT_REGISTRATION_ROOT_REQUIRED');
    check();
    return check;
  }

  captureScope(logicalDeviceId: string): () => void {
    const scope = this.currentScope(), k = key(scope, logicalDeviceId), revision = credentialRevisions.get(k) ?? 0;
    return () => {
      const now = this.currentScope();
      if (scope.authority !== now.authority || scope.accountId !== now.accountId || revision !== (credentialRevisions.get(k) ?? 0))
        throw Error('BLE_DIRECT_CREDENTIAL_SCOPE_CHANGED');
    };
  }

  subscribeChanges(logicalDeviceId: string, close: () => void): () => void {
    const scope = this.currentScope();
    const subscription = bleControllerCredentialChanges.subscribe(change => {
      if (change.logicalDeviceId === logicalDeviceId && change.authority === scope.authority && change.accountId === scope.accountId) close();
    });
    return () => subscription.unsubscribe();
  }

  async save(credential: BleControllerCredential): Promise<void> {
    if (!Capacitor.isNativePlatform()) throw new Error('BLE_DIRECT_SECURE_STORAGE_REQUIRED');
    const scope = this.currentScope();
    await this.saveForScope(scope, credential);
  }

  async load(logicalDeviceId: string): Promise<BleControllerCredential | undefined> {
    if (!Capacitor.isNativePlatform()) throw new Error('BLE_DIRECT_SECURE_STORAGE_REQUIRED');
    const scope = this.currentScope(),check=this.captureScope(logicalDeviceId);
    await credentialWrites.get(scopedPrefix(scope)+"_root_mutation");
    const value=await this.loadForScope(scope, logicalDeviceId, check);
    try{check();return value;}catch(error){if(value)clearBleControllerCredentialSecrets(value);throw error;}
  }

  async activateUno(credential:BleControllerCredential,check:()=>void):Promise<void>{
    if(!Capacitor.isNativePlatform()||!credential.unoFirstSetup||!credential.unoCompletion||credential.state!=='pending')throw Error('UNO_ACTIVATION_INVALID');
    const scope=this.currentScope(),k=key(scope,credential.logicalDeviceId),root=this.captureScope(credential.logicalDeviceId);
    check();root();
    await serializeWrite(k,async()=>{
      check();root();if(unknownCredentialWrites.has(k))throw Error('UNO_STORAGE_OWNER_REQUIRED');
      const original=await SecureStorage.getItem(k);check();root();if(original===null)throw Error('UNO_CHECKPOINT_MISSING');
      const stored=parseStoredCredential(original,scope,credential.logicalDeviceId);
      if(stored.state!=='pending'||stored.intentId!==base64UrlEncode(credential.intentId)||stored.commitId!==base64UrlEncode(credential.commitId)||stored.receipt!==base64UrlEncode(credential.receipt)||stored.deviceInstanceId!==base64UrlEncode(credential.deviceInstanceId)||stored.controllerId!==base64UrlEncode(credential.controllerId)||stored.controllerSecret!==base64UrlEncode(credential.controllerSecret)||stored.accessEpoch!==credential.accessEpoch||stored.credentialVersion!==credential.credentialVersion||stored.permissions!==15||JSON.stringify(snapshotUnoCompletion(stored.unoCompletion!))!==JSON.stringify(snapshotUnoCompletion(credential.unoCompletion!)))throw Error('UNO_CHECKPOINT_CHANGED');
      try {
        await SecureStorage.setItem(k,JSON.stringify({...stored,state:'active'}));
        check();root();changed(scope,credential.logicalDeviceId);
      }catch(error){
        // Native write cannot be cancelled. Hold the key queue until original
        // pending is restored; later replacements cannot dispatch before this.
        try{await SecureStorage.setItem(k,original);}catch{unknownCredentialWrites.add(k);throw Error('UNO_STORAGE_OWNER_REQUIRED');}
        throw error;
      }
    });
  }

  async findPending(deviceInstanceId: Uint8Array): Promise<BleControllerCredential | undefined> {
    return this.findByInstance(deviceInstanceId, 'enrollment');
  }

  async findWiFiProv(deviceInstanceId: Uint8Array, pendingOnly = false): Promise<BleControllerCredential | undefined> {
    return this.findByInstance(deviceInstanceId, 'wifiprov', pendingOnly);
  }

  private async findByInstance(
    deviceInstanceId: Uint8Array, source?: BleControllerCredentialSource, pendingOnly = false,
  ): Promise<BleControllerCredential | undefined> {
    return this.findByInstanceInternal(deviceInstanceId, source, pendingOnly);
  }

  async findForProvisioning(deviceInstanceId: Uint8Array): Promise<BleControllerCredential | undefined> {
    return this.findByInstance(deviceInstanceId);
  }

  private async findByInstanceInternal(
    deviceInstanceId: Uint8Array, source?: BleControllerCredentialSource, pendingOnly = false,
  ): Promise<BleControllerCredential | undefined> {
    if (!Capacitor.isNativePlatform()) throw new Error('BLE_DIRECT_SECURE_STORAGE_REQUIRED');
    if (!exactNonZero(deviceInstanceId, 16)) throw new Error('BLE_DIRECT_DEVICE_ID_INVALID');
    const scope = this.currentScope();
    const prefix = scopedPrefix(scope);
    let match: BleControllerCredential | undefined;
    try {
      for (const storedKey of new Set(await SecureStorage.keys())) {
        if (!storedKey.startsWith(prefix)) continue;
        const logicalDeviceId = storedKey.slice(prefix.length);
        const encoded = await settledCredentialRead(storedKey);
        if (encoded === null) continue;
        const stored = parseStoredCredential(await this.references(scope).expand(logicalDeviceId, encoded), scope, logicalDeviceId);
        const storedDeviceInstanceId = base64UrlDecode(stored.deviceInstanceId, 16);
        try {
          if ((source !== undefined && (storedCredentialSource(stored) !== source
            || (pendingOnly && stored.state !== 'pending')
            || (source === 'enrollment' ? stored.state !== 'pending' : !stored.cloudContext)))
            || !sameBytes(storedDeviceInstanceId, deviceInstanceId)) {
            continue;
          }
        } finally {
          storedDeviceInstanceId.fill(0);
        }
        if (match) throw new Error('BLE_DIRECT_PENDING_AMBIGUOUS');
        match = decodeStoredCredential(stored);
      }
      return match;
    } catch (error) {
      if (match) clearBleControllerCredentialSecrets(match);
      throw error;
    }
  }

  async listPending(): Promise<string[]> {
    if (!Capacitor.isNativePlatform()) throw new Error('BLE_DIRECT_SECURE_STORAGE_REQUIRED');
    const scope = this.currentScope();
    const prefix = scopedPrefix(scope);
    const output: string[] = [];
    for (const storedKey of new Set(await SecureStorage.keys())) {
      if (!storedKey.startsWith(prefix)) continue;
      const logicalDeviceId = storedKey.slice(prefix.length);
      const encoded = await settledCredentialRead(storedKey);
      if (encoded === null) continue;
      const stored = parseStoredCredential(await this.references(scope).expand(logicalDeviceId, encoded), scope, logicalDeviceId);
      if (stored.state === 'pending'
        && storedCredentialSource(stored) === 'enrollment') {
        output.push(logicalDeviceId);
      }
    }
    return output.sort();
  }

  async replacePresenceKeys(
    logicalDeviceId: string,
    presenceKeys: readonly BlePresenceCredential[],
  ): Promise<void> {
    if (!Capacitor.isNativePlatform()) throw new Error('BLE_DIRECT_SECURE_STORAGE_REQUIRED');
    const scope = this.currentScope();
    const credential = await this.loadForScope(scope, logicalDeviceId);
    if (!credential || credential.state !== 'active') {
      if (credential) clearBleControllerCredentialSecrets(credential);
      throw new Error('BLE_DIRECT_CREDENTIAL_NOT_FOUND');
    }
    const replacement = presenceKeys.map(value => ({
      state: value.state,
      accessEpoch: value.accessEpoch,
      version: value.version,
      key: value.key.slice(),
    }));
    try {
      await this.saveForScope(scope, { ...credential, presenceKeys: replacement });
    } finally {
      clearBleControllerCredentialSecrets(credential);
      for (const value of replacement) value.key.fill(0);
    }
  }

  async remove(logicalDeviceId: string): Promise<void> {
    if (!Capacitor.isNativePlatform()) throw new Error('BLE_DIRECT_SECURE_STORAGE_REQUIRED');
    const scope = this.currentScope(); changed(scope, logicalDeviceId);
    await mutateCredentialScope(scope, async () => {
      this.assertScope(scope);
      const k = key(scope, logicalDeviceId), encoded = await settledCredentialRead(k);
      this.assertScope(scope);
      if (encoded !== null && this.references(scope).isReference(encoded)) {
        await this.retireReferenceReaders(scope, JSON.parse(encoded).rootCredentialRef, [logicalDeviceId]);
        await this.references(scope).remove(logicalDeviceId, encoded);
      } else await serializeWrite(k, () => SecureStorage.removeItem(k));
    });
  }

  async prepareAccessRegistrationReference(input: AccessRegistrationReferencePreparation): Promise<void> {
    if (!Capacitor.isNativePlatform()) throw Error('BLE_DIRECT_SECURE_STORAGE_REQUIRED');
    validateAccessRegistrationRoot(input.expectedRoot);
    const scope = this.currentScope(), prepared = {
      ...input, expectedRoot: { ...input.expectedRoot }, commitId: input.commitId.slice(),
    };
    key(scope, prepared.sourceLogicalDeviceId); key(scope, prepared.targetLogicalDeviceId);
    if (prepared.sourceLogicalDeviceId === prepared.targetLogicalDeviceId
      || !u32(prepared.bindingRevision) || !exactNonZero(prepared.commitId, 16)
      || !base64UrlDecode(prepared.intentId, 16).some(Boolean)
      || !base64UrlDecode(prepared.rootBindingId, 16).some(Boolean)) throw Error('ACCESS_REGISTRATION_CONTEXT_INVALID');
    await mutateCredentialScope(scope, async () => {
      this.assertScope(scope);
      const credential = await this.loadForScope(scope, prepared.sourceLogicalDeviceId);
      if (!credential || credential.state !== 'active' || credential.keyRotation) {
        if (credential) clearBleControllerCredentialSecrets(credential);
        throw Error('ACCESS_REGISTRATION_SOURCE_ACTIVE_REQUIRED');
      }
      try {
        const expected = prepared.expectedRoot;
        const fingerprint = await new BleDirectCrypto().adminFingerprint(credential.controllerId, credential.controllerSecret);
        try {
          if (base64UrlEncode(credential.deviceInstanceId) !== expected.deviceInstanceId
            || credential.accessEpoch !== expected.accessEpoch || base64UrlEncode(credential.controllerId) !== expected.controllerId
            || credential.credentialVersion !== expected.credentialVersion || base64UrlEncode(fingerprint) !== expected.adminFingerprint
            || credential.cloudContext?.credentialVersion !== expected.cloudCredentialVersion
            || (credential.rootCredentialRef !== undefined && credential.rootCredentialRef !== prepared.rootBindingId))
            throw Error('ACCESS_REGISTRATION_ROOT_CONTEXT_CHANGED');
        } finally { fingerprint.fill(0); }
        const context: AccessRegistrationCredentialContext = { intentId: prepared.intentId,
          sourceLogicalDeviceId: prepared.sourceLogicalDeviceId, rootBindingId: prepared.rootBindingId,
          bindingRevision: prepared.bindingRevision };
        const target: BleControllerCredential = { ...credential, source: 'access-registration', state: 'pending',
          logicalDeviceId: prepared.targetLogicalDeviceId, rootCredentialRef: prepared.rootBindingId,
          cloudContext: undefined, presenceKeys: undefined, keyRotation: undefined,
          registrationContext: context, intentId: base64UrlDecode(prepared.intentId, 16),
          commitId: prepared.commitId, receipt: new Uint8Array() };
        const source = this.storedForScope(scope, credential), targetStored = this.storedForScope(scope, target);
        await this.retireReferenceReaders(scope, prepared.rootBindingId, [prepared.sourceLogicalDeviceId, prepared.targetLogicalDeviceId]);
        await this.references(scope).prepare(prepared.rootBindingId, source, targetStored,
          { bindingRevision: prepared.bindingRevision, expectedRoot: prepared.expectedRoot,
            materialOwnerLogicalDeviceId: prepared.sourceLogicalDeviceId });
        for (const logicalDeviceId of [prepared.sourceLogicalDeviceId, prepared.targetLogicalDeviceId])
          changed(scope, logicalDeviceId);
      } finally { clearBleControllerCredentialSecrets(credential); prepared.commitId.fill(0); }
    });
  }

  async confirmAccessRegistrationReference(logicalDeviceId: string, intentId: string): Promise<void> {
    await this.finishAccessRegistrationReference(logicalDeviceId, intentId, false);
  }

  async applyRegistrationPresence(value: RegistrationPresenceBinding): Promise<string[]> {
    if (!Capacitor.isNativePlatform()) throw Error('BLE_DIRECT_SECURE_STORAGE_REQUIRED');
    const scope = this.currentScope(), binding = await validateRegistrationPresenceBinding(value); this.assertScope(scope);
    return mutateCredentialScope(scope, async () => {
      this.assertScope(scope);
      const encoded = await SecureStorage.getItem(key(scope, binding.logicalDeviceId)); this.assertScope(scope);
      if (encoded === null || !this.references(scope).isReference(encoded)) throw Error('ACCESS_REGISTRATION_PRESENCE_CONTEXT_REQUIRED');
      const notify = (ids: string[]) => { this.assertScope(scope); for (const logicalDeviceId of ids)
        changed(scope, logicalDeviceId); };
      const ids = await this.references(scope).applyPresence(binding.logicalDeviceId, encoded, binding, notify);
      return ids;
    });
  }

  async replaceRegistrationPresenceKeys(logicalDeviceId: string, keys: readonly BlePresenceCredential[]): Promise<void> {
    await this.mutateRegistrationPresence(logicalDeviceId, keys, false);
  }
  async saveRegistrationPresenceCandidate(logicalDeviceId: string, candidate: BlePresenceCredential): Promise<void> {
    await this.mutateRegistrationPresence(logicalDeviceId, [candidate], true);
  }
  private async mutateRegistrationPresence(id: string, keys: readonly BlePresenceCredential[], pending: boolean): Promise<void> {
    if (!Capacitor.isNativePlatform()) throw Error('BLE_DIRECT_SECURE_STORAGE_REQUIRED');
    const scope = this.currentScope(), copied = keys.map(value => ({ ...value, key: value.key.slice() }));
    try {
      await mutateCredentialScope(scope, async () => {
        this.assertScope(scope); const encoded = await SecureStorage.getItem(key(scope, id)); this.assertScope(scope);
        const references = this.references(scope);
        if (encoded === null || !references.isReference(encoded)) throw Error('ACCESS_REGISTRATION_PRESENCE_CONTEXT_REQUIRED');
        const credential = await this.loadForScope(scope, id);
        if (!credential) throw Error('BLE_DIRECT_CREDENTIAL_NOT_FOUND');
        try {
          if (!validPresenceKeys(copied, credential.accessEpoch, true) || !copied.some(value => value.state === 'current'))
            throw Error('ACCESS_REGISTRATION_PRESENCE_INVALID');
          const stored = copied.map(value => ({ ...value, key: base64UrlEncode(value.key) }));
          if (pending) { await this.retireReferenceReaders(scope, credential.rootCredentialRef!, [id]); await references.savePresenceCandidate(id, encoded, stored[0]); }
          else {
            const notify = (ids: string[]) => { this.assertScope(scope); for (const logicalDeviceId of ids)
              changed(scope, logicalDeviceId); };
            await references.replacePresence(id, encoded, stored, notify);
          }
        } finally { clearBleControllerCredentialSecrets(credential); }
      });
    } finally { for (const value of copied) value.key.fill(0); }
  }

  async loadForRootReference(logicalDeviceId: string, rootCredentialRef: string): Promise<BleControllerCredential | undefined> {
    if (!base64UrlDecode(rootCredentialRef, 16).some(Boolean)) throw Error('ACCESS_REGISTRATION_ROOT_CONTEXT_CHANGED');
    const credential = await this.load(logicalDeviceId);
    if (credential && credential.rootCredentialRef !== rootCredentialRef) {
      clearBleControllerCredentialSecrets(credential); throw Error('ACCESS_REGISTRATION_ROOT_CONTEXT_CHANGED');
    }
    return credential;
  }

  // Only the explicit coordinator calls this after an authoritative closed
  // server intent; generic remove deliberately retains unresolved references.
  async retireAccessRegistrationReference(logicalDeviceId: string, intentId: string): Promise<void> {
    await this.finishAccessRegistrationReference(logicalDeviceId, intentId, true);
  }

  // Explicit known-root invalidation only. It neither rotates material nor
  // assigns presence access to another logical product.
  async invalidateRootReferences(rootCredentialRef: string): Promise<string[]> {
    if (!Capacitor.isNativePlatform()) throw Error('BLE_DIRECT_SECURE_STORAGE_REQUIRED');
    const scope = this.currentScope();
    return mutateCredentialScope(scope, async () => {
      this.assertScope(scope);
      await this.retireReferenceReaders(scope, rootCredentialRef, [], 'root_invalidated');
      const ids = await this.references(scope).invalidate(rootCredentialRef); this.assertScope(scope);
      return ids;
    });
  }

  private async finishAccessRegistrationReference(id: string, intentId: string, retired: boolean): Promise<void> {
    if (!Capacitor.isNativePlatform()) throw Error('BLE_DIRECT_SECURE_STORAGE_REQUIRED');
    const scope = this.currentScope();
    await mutateCredentialScope(scope, async () => {
      this.assertScope(scope);
      if (retired) {
        const encoded = await SecureStorage.getItem(key(scope, id)); this.assertScope(scope);
        if (encoded === null) return;
        const reference = JSON.parse(encoded);
        await this.retireReferenceReaders(scope, reference.rootCredentialRef, [id]);
        await this.references(scope).retire(id, encoded, intentId); this.assertScope(scope);
        changed(scope, id);
        return;
      }
      const credential = await this.loadForScope(scope, id);
      if (!credential) throw Error('BLE_DIRECT_CREDENTIAL_NOT_FOUND');
      try {
        if (credential.source !== 'access-registration' || credential.registrationContext?.intentId !== intentId)
          throw Error('ACCESS_REGISTRATION_REFERENCE_CONFLICT');
        const encoded = await SecureStorage.getItem(key(scope, id));
        this.assertScope(scope);
        if (!encoded) throw Error('BLE_DIRECT_ROOT_REFERENCE_CORRUPT');
        await this.retireReferenceReaders(scope, credential.rootCredentialRef!, [id]);
        await this.references(scope).save(id, encoded, this.storedForScope(scope, { ...credential, state: 'active' }));
        changed(scope, id);
      } finally { clearBleControllerCredentialSecrets(credential); }
    });
  }

  private references(scope: DeviceV2AccountScope): CredentialRootReferences {
    return new CredentialRootReferences(scope, () => this.assertScope(scope), id => key(scope, id));
  }

  private async retireReferenceReaders(scope: DeviceV2AccountScope, rootRef: string, seeds: readonly string[], reason?: 'root_invalidated'): Promise<void> {
    if (!base64UrlDecode(rootRef, 16).some(Boolean)) throw Error('BLE_DIRECT_ROOT_REFERENCE_CORRUPT');
    const ids = new Set(seeds), prefix = scopedPrefix(scope), keys = await SecureStorage.keys();
    this.assertScope(scope);
    if (keys.length > 4096) throw Error('BLE_DIRECT_REFERENCE_BOUND');
    for (const storedKey of keys) {
      if (!storedKey.startsWith(prefix)) continue;
      const raw = await settledCredentialRead(storedKey); this.assertScope(scope);
      if (raw !== null) {
        const reference = JSON.parse(raw);
        if (reference.version === 7 && reference.rootCredentialRef === rootRef) ids.add(storedKey.slice(prefix.length));
      }
    }
    for (const id of ids) changed(scope, id, reason);
  }

  private assertScope(scope: DeviceV2AccountScope): void {
    const current = this.currentScope();
    if (current.authority !== scope.authority || current.accountId !== scope.accountId)
      throw Error('BLE_DIRECT_CREDENTIAL_SCOPE_CHANGED');
  }

  async removeDeletedRegistration(logicalDeviceId: string, expectedWiFiProvInstance?: Uint8Array): Promise<{ cleanupPending: boolean }> {
    // Browser builds cannot own native BLE credentials. This does not claim
    // that another phone or the MCU has lost its physical authorization.
    if (!Capacitor.isNativePlatform()) return { cleanupPending: false };
    if (expectedWiFiProvInstance !== undefined && !exactNonZero(expectedWiFiProvInstance, 16))
      throw Error('WIFIPROV_CHECKPOINT_CONFLICT');
    const expectedInstance = expectedWiFiProvInstance === undefined ? undefined : base64UrlEncode(expectedWiFiProvInstance);
    const scope = this.currentScope(), storedKey = key(scope, logicalDeviceId);
    return mutateCredentialScope(scope, async () => {
      this.assertScope(scope);
      const encoded = await SecureStorage.getItem(storedKey); this.assertScope(scope);
      if (encoded === null) {
        changed(scope, logicalDeviceId);
        return { cleanupPending: false };
      }
      const references = this.references(scope);
      let cleanupPending: boolean;
      if (references.isReference(encoded)) { await this.retireReferenceReaders(scope, JSON.parse(encoded).rootCredentialRef, [logicalDeviceId]); cleanupPending = await references.removeDeleted(logicalDeviceId, encoded, expectedInstance); }
      else {
        const stored = parseStoredCredential(encoded, scope, logicalDeviceId);
        if (expectedInstance !== undefined && (stored.source !== 'wifiprov' || stored.deviceInstanceId !== expectedInstance))
          throw Error('WIFIPROV_CHECKPOINT_CONFLICT');
        if (!['pending', 'active'].includes(stored.state)) throw Error('BLE_DIRECT_CREDENTIAL_CORRUPT');
        cleanupPending = stored.state === 'pending' || stored.keyRotation !== undefined;
        if (!cleanupPending) { this.assertScope(scope); await SecureStorage.removeItem(storedKey); }
      }
      this.assertScope(scope);
      changed(scope, logicalDeviceId);
      return { cleanupPending };
    });
  }

  private currentScope(): DeviceV2AccountScope {
    return validateDeviceV2AccountScope(this.scope());
  }

  private async loadForScope(
    scope: DeviceV2AccountScope,
    logicalDeviceId: string,
    checkRegistration?: () => void,
  ): Promise<BleControllerCredential | undefined> {
    const encoded = await settledCredentialRead(key(scope, logicalDeviceId));
    if (encoded === null) return undefined;
    let fingerprint: string | undefined;
    const expanded = await this.references(scope).expand(logicalDeviceId, encoded,
      checkRegistration ? root => { fingerprint = root.expectedRoot.adminFingerprint; } : undefined);
    const credential = decodeStoredCredential(parseStoredCredential(expanded, scope, logicalDeviceId));
    try {
      if (checkRegistration && fingerprint && credential.state === 'active') {
        checkRegistration();
        const actual = await new BleDirectCrypto().adminFingerprint(credential.controllerId, credential.controllerSecret);
        try {
          checkRegistration();
          if (base64UrlEncode(actual) !== fingerprint) throw Error('ACCESS_REGISTRATION_ROOT_CONTEXT_CHANGED');
        } finally { actual.fill(0); }
        const original = registrationAdmissionContext(credential);
        this.registeredCredentials.set(credential, () => {
          checkRegistration();
          if (registrationAdmissionContext(credential) !== original) throw Error('BLE_DIRECT_REGISTRATION_ROOT_CHANGED');
        });
      }
      return credential;
    } catch (error) { clearBleControllerCredentialSecrets(credential); throw error; }
  }

  private async saveForScope(
    scope: DeviceV2AccountScope,
    credential: BleControllerCredential,
  ): Promise<void> {
    const stored = this.storedForScope(scope, credential);
    changed(scope, credential.logicalDeviceId);
    const encoded=JSON.stringify(stored);
    await mutateCredentialScope(scope, async () => {
      this.assertScope(scope);
      const k = key(scope, credential.logicalDeviceId);
      // A replacement is an explicit write, not a read of a usable credential.
      // Wait for native activation/restoration to settle, including rejection,
      // then preserve any shared-root representation before overwriting it.
      await credentialWrites.get(k)?.catch(() => {});
      const old = await SecureStorage.getItem(k);
      this.assertScope(scope);
      if (old !== null && this.references(scope).isReference(old)) {
        await this.retireReferenceReaders(scope, JSON.parse(old).rootCredentialRef, [credential.logicalDeviceId]);
        await this.references(scope).save(credential.logicalDeviceId, old, stored);
      } else {
        if (stored.rootCredentialRef !== undefined) throw Error('BLE_DIRECT_ROOT_REFERENCE_CORRUPT');
        await serializeWrite(k,async()=>{this.assertScope(scope);await SecureStorage.setItem(k,encoded);this.assertScope(scope);unknownCredentialWrites.delete(k);});
      }
    });
  }
  private storedForScope(scope: DeviceV2AccountScope, credential: BleControllerCredential): StoredCredential {
    validateCredential(credential);
    const source = credential.source ?? 'enrollment';
    const rotation = credential.keyRotation;
    const stored: StoredCredential = {
      version: credential.keyRotation ? 6 : 5,
      authority: scope.authority,
      accountId: scope.accountId,
      source,
      state: credential.state,
      logicalDeviceId: credential.logicalDeviceId,
      deviceInstanceId: base64UrlEncode(credential.deviceInstanceId),
      accessEpoch: credential.accessEpoch,
      controllerId: base64UrlEncode(credential.controllerId),
      controllerSecret: base64UrlEncode(credential.controllerSecret),
      credentialVersion: credential.credentialVersion,
      permissions: credential.permissions,
      cloudContext: credential.cloudContext && { credentialVersion: credential.cloudContext.credentialVersion,
        locator: credential.cloudContext.locator },
      keyRotation: rotation && { phase: rotation.phase, operationId: rotation.operationId,
        previousContext: { credentialVersion: rotation.previousContext.credentialVersion, locator: rotation.previousContext.locator },
        expectedAdmin: rotation.expectedAdmin && { accessEpoch: rotation.expectedAdmin.accessEpoch,
          controllerId: rotation.expectedAdmin.controllerId } },
      presenceKeys: credential.presenceKeys?.map(value => ({
        state: value.state,
        accessEpoch: value.accessEpoch,
        version: value.version,
        key: base64UrlEncode(value.key),
      })),
      intentId: base64UrlEncode(credential.intentId),
      commitId: base64UrlEncode(credential.commitId),
      receipt: base64UrlEncode(credential.receipt),
      rootCredentialRef: credential.rootCredentialRef,
      registrationContext: credential.registrationContext,
      presenceBinding: credential.presenceBinding,
      ...(credential.unoFirstSetup?{unoFirstSetup:true as const}:{}),
      ...(credential.unoCompletion!==undefined?{unoCompletion:snapshotUnoCompletion(credential.unoCompletion)}:{}),
    };
    return stored;
  }

}

function key(scope: DeviceV2AccountScope, logicalDeviceId: string): string {
  try {
    logicalDevicePeerId(logicalDeviceId);
  } catch {
    throw new Error('BLE_DIRECT_LOGICAL_DEVICE_ID_INVALID');
  }
  return scopedPrefix(scope) + logicalDeviceId;
}

const CREDENTIAL_PREFIX = 'blinker_v2_ble_credential_';

function scopedPrefix(scope: DeviceV2AccountScope): string {
  return deviceV2AccountStoragePrefix(CREDENTIAL_PREFIX, scope);
}

function parseStoredCredential(
  encoded: string,
  scope: DeviceV2AccountScope,
  logicalDeviceId: string,
): StoredCredential {
  let parsed: unknown;
  try {
    parsed = JSON.parse(encoded);
  } catch {
    throw new Error('BLE_DIRECT_CREDENTIAL_CORRUPT');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('BLE_DIRECT_CREDENTIAL_CORRUPT');
  }
  const stored = parsed as StoredCredential;
  if ((stored.version !== 5 && stored.version !== 6)
    || (stored.version === 6) !== (stored.keyRotation !== undefined)
    || stored.authority !== scope.authority
    || stored.accountId !== scope.accountId
    || stored.logicalDeviceId !== logicalDeviceId) {
    throw new Error('BLE_DIRECT_CREDENTIAL_CORRUPT');
  }
  storedCredentialSource(stored);
  return stored;
}

function storedCredentialSource(stored: StoredCredential): BleControllerCredentialSource {
  const source = stored.source;
  if (source !== 'enrollment' && source !== 'wifiprov' && source !== 'access-registration') {
    throw new Error('BLE_DIRECT_CREDENTIAL_CORRUPT');
  }
  return source;
}

function decodeStoredCredential(stored: StoredCredential): BleControllerCredential {
  const source = storedCredentialSource(stored);
  const credential: BleControllerCredential = {
    ...(stored.unoFirstSetup!==undefined?{unoFirstSetup:stored.unoFirstSetup}:{}),
    ...(stored.unoCompletion!==undefined?{unoCompletion:snapshotUnoCompletion(stored.unoCompletion)}:{}),
    source,
    state: stored.state,
    logicalDeviceId: stored.logicalDeviceId,
    deviceInstanceId: base64UrlDecode(stored.deviceInstanceId, 16),
    accessEpoch: stored.accessEpoch,
    controllerId: base64UrlDecode(stored.controllerId, 16),
    controllerSecret: base64UrlDecode(stored.controllerSecret, 32),
    credentialVersion: stored.credentialVersion,
    permissions: stored.permissions,
    cloudContext: stored.cloudContext,
    rootCredentialRef: stored.rootCredentialRef,
    registrationContext: stored.registrationContext,
    presenceBinding: stored.presenceBinding,
    presenceWriteCandidate: stored.presenceWriteCandidate && { ...stored.presenceWriteCandidate, key: base64UrlDecode(stored.presenceWriteCandidate.key, 16) },
    keyRotation: stored.keyRotation,
    presenceKeys: stored.presenceKeys?.map(value => ({
      state: value.state,
      accessEpoch: value.accessEpoch,
      version: value.version,
      key: base64UrlDecode(value.key, 16),
    })),
    intentId: source === 'wifiprov'
      ? new Uint8Array()
      : base64UrlDecode(stored.intentId, 16),
    commitId: source === 'wifiprov'
      ? new Uint8Array()
      : base64UrlDecode(stored.commitId, 16),
    receipt: source === 'wifiprov' || source === 'access-registration'
      ? new Uint8Array()
      : base64UrlDecode(stored.receipt),
  };
  try {
    validateCredential(credential);
    return credential;
  } catch (error) {
    clearBleControllerCredentialSecrets(credential);
    throw error;
  }
}

function validateCredential(credential: BleControllerCredential): void {
  if(credential.unoFirstSetup!==undefined&&credential.unoFirstSetup!==true)throw Error('UNO_CHECKPOINT_INVALID');
  if(credential.unoCompletion!==undefined){const c=snapshotUnoCompletion(credential.unoCompletion);
    if(credential.source==='wifiprov'||c.deviceInstanceId!==base64UrlEncode(credential.deviceInstanceId)||c.controllerId!==base64UrlEncode(credential.controllerId)||c.accessEpoch!==credential.accessEpoch||c.credentialVersion!==credential.credentialVersion||credential.permissions!==15)throw Error('UNO_COMPLETION_ROOT_MISMATCH');}
  try {
    logicalDevicePeerId(credential.logicalDeviceId);
  } catch {
    throw new Error('BLE_DIRECT_LOGICAL_DEVICE_ID_INVALID');
  }
  const source = credential.source ?? 'enrollment';
  const validEvidence = source === 'wifiprov'
    ? (credential.state === 'active' || !!credential.cloudContext)
      && credential.intentId.length === 0
      && credential.commitId.length === 0
      && credential.receipt.length === 0
    : source === 'enrollment'
      ? exactNonZero(credential.intentId, 16)
        && exactNonZero(credential.commitId, 16)
        && credential.receipt.length > 0
        && credential.receipt.length <= 145
      : source === 'access-registration'
        ? exactNonZero(credential.intentId, 16) && exactNonZero(credential.commitId, 16)
          && credential.receipt.length === 0 && validRegistrationContext(credential)
        : false;
  if ((credential.state !== 'pending' && credential.state !== 'active')
    || !exactNonZero(credential.deviceInstanceId, 16)
    || !u32(credential.accessEpoch) || !exactNonZero(credential.controllerId, 16)
    || !exactNonZero(credential.controllerSecret, 32)
    || credential.credentialVersion !== 1 || credential.permissions !== 0x0f
    || !validPresenceKeys(credential.presenceKeys, credential.accessEpoch, credential.presenceBinding !== undefined)
    || !validPresenceBinding(credential)
    || !validKeyRotation(credential)
    || (credential.cloudContext !== undefined && (source !== 'wifiprov'
      || !u32(credential.cloudContext.credentialVersion)
      || !/^[A-Za-z0-9_-]{22}$/.test(credential.cloudContext.locator)
      || base64UrlDecode(credential.cloudContext.locator, 16).every(byte => byte === 0)))
    || !validEvidence) {
    throw new Error('BLE_DIRECT_CREDENTIAL_INVALID');
  }
}

function validKeyRotation(credential: BleControllerCredential): boolean {
  const rotation = credential.keyRotation;
  if (rotation === undefined) return true;
  try {
    const previous = rotation.previousContext, expected = rotation.expectedAdmin;
    return credential.source === 'wifiprov' && credential.state === 'pending'
      && credential.presenceKeys === undefined && !!credential.cloudContext
      && (rotation.phase === 'prepared' || rotation.phase === 'key-ready')
      && base64UrlDecode(rotation.operationId, 16).some(Boolean)
      && u32(previous.credentialVersion) && previous.credentialVersion < 0xffffffff
      && base64UrlDecode(previous.locator, 16).some(Boolean)
      && (expected === undefined || (u32(expected.accessEpoch) && expected.accessEpoch < 0xffffffff
        && base64UrlDecode(expected.controllerId, 16).some(Boolean)
        && expected.controllerId !== base64UrlEncode(credential.controllerId)))
      && credential.accessEpoch === (expected ? expected.accessEpoch + 1 : 1)
      && (rotation.phase === 'prepared'
        ? credential.cloudContext.credentialVersion === previous.credentialVersion && credential.cloudContext.locator === previous.locator
        : credential.cloudContext.credentialVersion === previous.credentialVersion + 1 && credential.cloudContext.locator !== previous.locator);
  } catch { return false; }
}

function validPresenceKeys(
  values: BlePresenceCredential[] | undefined,
  currentAccessEpoch: number,
  allowEmpty = false,
): boolean {
  if (values === undefined) return true;
  if (values.length < 1 || values.length > 2) return false;
  const states = new Set(values.map(value => value.state));
  const versions = new Set(values.map(value => value.version));
  const current = values.find(value => value.state === 'current');
  return states.size === values.length
    && versions.size === values.length
    && (!!current || allowEmpty)
    && (!current || current.accessEpoch === currentAccessEpoch)
    && values.every(value => (value.state === 'current' || value.state === 'previous')
      && u32(value.accessEpoch) && u32(value.version)
      && exactNonZero(value.key, 16));
}

export function clearBleControllerCredentialSecrets(
  credential: BleControllerCredential,
): void {
  credential.controllerSecret.fill(0);
  for (const presence of credential.presenceKeys ?? []) presence.key.fill(0);
  credential.presenceWriteCandidate?.key.fill(0);
}

function exactNonZero(value: Uint8Array, size: number): boolean {
  return value instanceof Uint8Array
    && value.length === size
    && value.some(byte => byte !== 0);
}

function u32(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff;
}

function validRegistrationContext(credential: BleControllerCredential): boolean {
  const context = credential.registrationContext;
  try {
    return !!context && !!credential.rootCredentialRef && context.rootBindingId === credential.rootCredentialRef
      && base64UrlDecode(context.rootBindingId, 16).some(Boolean) && u32(context.bindingRevision)
      && context.intentId === base64UrlEncode(credential.intentId)
      && !!logicalDevicePeerId(context.sourceLogicalDeviceId)
      && context.sourceLogicalDeviceId !== credential.logicalDeviceId;
  } catch { return false; }
}

// Non-secret snapshot retained by the private holder after connect zeroizes
// the temporary credential secret. Root/revision/owner validation above is
// mandatory even when no Presence grant exists or the source card was removed.
function registrationAdmissionContext(credential: BleControllerCredential): string {
  if (credential.source !== 'access-registration' || credential.state !== 'active'
    || credential.permissions !== 15 || credential.keyRotation || credential.cloudContext
    || credential.credentialVersion !== 1 || !validRegistrationContext(credential))
    throw Error('BLE_DIRECT_REGISTRATION_ROOT_CHANGED');
  const context = credential.registrationContext!;
  return JSON.stringify([credential.logicalDeviceId, credential.rootCredentialRef, context.bindingRevision,
    context.sourceLogicalDeviceId, context.intentId, base64UrlEncode(credential.intentId), base64UrlEncode(credential.commitId),
    base64UrlEncode(credential.deviceInstanceId), credential.accessEpoch, base64UrlEncode(credential.controllerId),
    credential.credentialVersion]);
}

function validPresenceBinding(credential: BleControllerCredential): boolean {
  try {
    const binding = credential.presenceBinding, pending = credential.presenceWriteCandidate;
    if (!binding) return pending === undefined;
    registrationPresenceReference(binding);
    if (binding.rootBindingId !== credential.rootCredentialRef || credential.state !== 'active'
      || (binding.canWritePresence && binding.materialOwnerLogicalDeviceId !== credential.logicalDeviceId)) return false;
    return pending === undefined || binding.canWritePresence && pending.state === 'current'
      && pending.accessEpoch === credential.accessEpoch && u32(pending.version) && exactNonZero(pending.key, 16);
  } catch { return false; }
}


async function mutateCredentialScope<T>(scope: DeviceV2AccountScope, work: () => Promise<T>): Promise<T> {
  let result!: T;
  await serializeWrite(scopedPrefix(scope)+"_root_mutation", async () => { result = await work(); });
  return result;
}
