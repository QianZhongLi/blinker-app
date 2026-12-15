import { decodeDirectDeviceHelloBody, encodeDirectAppHelloBody, DIRECT_FEATURE_NETWORK_MAINTENANCE } from '../../protocol/device-v2/direct-hello';
import {
  Bbp2MessageKind,
  DeviceV2Manifest,
} from '../../protocol/device-v2';
import { BleEnrollmentApi } from './api';
import { GatewayHttpError } from '../../model/response.model';
import {
  BleControllerCredential,
  BleControllerCredentialStore,
  clearBleControllerCredentialSecrets,
} from './credential-store';
import {
  BleDirectCrypto,
  DirectSecureContext,
  DirectSecureInitiator,
  NoiseNnInitiator,
  NoisePattern,
  controllerAuthProof,
  constantTimeEqual,
} from './crypto';
import {
  BleDirectRecordLink,
  BleDirectTarget,
} from './transport';
import { matchesBlePresenceLocator } from './presence';
import { UnoWifiAdapter, unoWifiProfile } from './uno-wifi';
import { snapshotUnoCompletion } from './uno-completion';
import { AccessRegistrationIntent, accessRegistrationConfirmationDigest, validateAccessRegistrationIntent } from './access-registration-contract';
import { base64UrlDecode } from './wire';
import { BleDirectSecureChannel } from './secure-channel';
import { BleDirectSession } from './session';
import { createAdminTaskPrivateHolder, AdminTaskPrivateLease, AdminTaskNonceReservation, AdminTaskDeadline } from './admin-task-private-holder';
import {base64UrlEncode} from '../base64url';
import {
  BleApplicationMode,
  ControllerMutationReceipt,
  LocalSecureRecordType,
  decodeBleEnrollmentGrant,
  decodeBleEnrollmentHelloResponse,
  decodeBleEnrollmentResponse,
  decodeControllerAuthAuthorized,
  decodeControllerAuthChallenge,
  decodeControllerMutationReceipt,
  decodeLocalSecureRecord,
  encodeBleEnrollmentHelloRequest,
  encodeBleEnrollmentRequest,
  encodeControllerAuthInit,
  encodeControllerAuthProof,
  encodeControllerMutationReceipt,
  encodeControllerReceiptTranscript,
  encodeLocalSecureRecord,
  localSecureNoisePrologue,
  makeBbp2Frame,
  parseBbp2Response,
  provisioningNoisePattern,
  sameBytes,
} from './wire';

// Allow Android's initial GATT scheduling to settle before the application
// Noise handshake. This is not an SMP/pairing timeout.
const INITIAL_HANDSHAKE_WRITE_TIMEOUT_MS = 45_000;

export interface BleDirectEnrollmentOptions {
  displayName: string;
  psk?: Uint8Array;
}

export interface BleDirectEnrollmentResult {
  logicalDeviceId: string;
  session: BleDirectSession;
}

export interface BleDirectEnrollmentObserver {
  pendingCredentialSaved(logicalDeviceId: string): Promise<void>;
}

export class BleDirectClient {
  private readonly credentialScopes = new WeakMap<object, () => void>();
  private readonly taskHolders = new WeakMap<BleDirectSession, ReturnType<typeof createAdminTaskPrivateHolder>>();
  private typedConnectionGeneration=0;
  constructor(
    private readonly link: BleDirectRecordLink,
    private readonly api: BleEnrollmentApi,
    private readonly store: BleControllerCredentialStore,
    private readonly crypto = new BleDirectCrypto(),
    private readonly loadManifest?: (logicalDeviceId: string) => DeviceV2Manifest | undefined,
    private readonly typedAdminTasksEnabled = false,
    private readonly checkAccount?: () => void,
    private readonly networkMaintenanceEnabled = false,
  ) {}

  captureAdminTaskPrivateLease(session: BleDirectSession, reservation?:AdminTaskNonceReservation): AdminTaskPrivateLease | undefined {
    if (!this.typedAdminTasksEnabled || session.state !== 'ready') return undefined;
    return this.taskHolders.get(session)?.capture(reservation);
  }

  readAdminTaskBudget(session:BleDirectSession) {
    if(!this.typedAdminTasksEnabled||session.state!=='ready')throw Error('TASK_BLE_CONNECTION_REQUIRED');
    const holder=this.taskHolders.get(session);if(!holder)throw Error('TASK_BLE_CAPABILITY_REQUIRED');
    return holder.readBudget();
  }
  reserveAdminTaskBudget(session:BleDirectSession,limit:number):AdminTaskNonceReservation {
    if(!this.typedAdminTasksEnabled||session.state!=='ready')throw Error('TASK_BLE_CONNECTION_REQUIRED');
    const holder=this.taskHolders.get(session);if(!holder)throw Error('TASK_BLE_CAPABILITY_REQUIRED');
    return holder.reserveNonceBudget(limit);
  }

  captureAdminTaskPrivateContext(session:BleDirectSession){
    if(!this.typedAdminTasksEnabled||session.state!=='ready')return undefined;
    return this.taskHolders.get(session)?.context();
  }

  async authenticateAccessRegistration(
    value: AccessRegistrationIntent, target: BleDirectTarget, assertCurrent: () => void, signal: AbortSignal,
  ): Promise<{ session: BleDirectSession; confirmationDigest: string }> {
    validateAccessRegistrationIntent(value);
    const intent = { ...value, expectedRoot: { ...value.expectedRoot } };
    let checkRoot: (() => void) | undefined;
    const check = () => {
      if (signal.aborted) throw signal.reason ?? Error('ACCESS_REGISTRATION_CANCELLED');
      assertCurrent();
      checkRoot?.();
      if (intent.state !== 'prepared' || Date.now() >= intent.expiresAt) throw Error('ACCESS_REGISTRATION_CLOSED');
    };
    check();
    if (target.profile.mode !== BleApplicationMode.Direct) throw Error('ACCESS_REGISTRATION_DIRECT_REQUIRED');
    checkRoot = this.store.captureScope?.(intent.sourceLogicalDeviceId);
    if (!checkRoot) throw Error('ACCESS_REGISTRATION_ROOT_GUARD_REQUIRED');
    check();
    const credential = await this.requireCredential(intent.sourceLogicalDeviceId);
    let session: BleDirectSession | undefined;
    const abort = () => { void this.link.disconnect().catch(() => undefined); };
    try {
      check();
      if (credential.state !== 'active' || credential.keyRotation
        || credential.accessEpoch !== intent.expectedRoot.accessEpoch
        || base64UrlEncode(credential.deviceInstanceId) !== intent.expectedRoot.deviceInstanceId
        || base64UrlEncode(credential.controllerId) !== intent.expectedRoot.controllerId
        || credential.credentialVersion !== intent.expectedRoot.credentialVersion
        || credential.cloudContext?.credentialVersion !== intent.expectedRoot.cloudCredentialVersion)
        throw Error('ACCESS_REGISTRATION_ROOT_CONTEXT_CHANGED');
      const fingerprint = await this.crypto.adminFingerprint(credential.controllerId, credential.controllerSecret);
      try { if (base64UrlEncode(fingerprint) !== intent.expectedRoot.adminFingerprint) throw Error('ACCESS_REGISTRATION_ROOT_CONTEXT_CHANGED'); }
      finally { fingerprint.fill(0); }
      check(); signal.addEventListener('abort', abort, { once: true });
      await this.link.connect(target); check();
      let confirmationDigest: string | undefined;
      session = await this.authenticate(intent.targetLogicalDeviceId, credential, {
        clientNonce: base64UrlDecode(intent.clientNonce, 16), check,
        confirmed: async context => { confirmationDigest = await accessRegistrationConfirmationDigest(this.crypto, intent, context); },
      });
      check();
      if (!confirmationDigest) throw Error('ACCESS_REGISTRATION_CONFIRMATION_MISSING');
      return { session, confirmationDigest };
    } catch (error) {
      if (session) await session.close().catch(() => undefined);
      else await this.link.disconnect().catch(() => undefined);
      throw error;
    } finally {
      signal.removeEventListener('abort', abort);
      clearBleControllerCredentialSecrets(credential);
      try { this.link.finishBootstrap?.(); } catch { /* Original optional carrier hint. */ }
    }
  }

  async enroll(
    target: BleDirectTarget,
    options: BleDirectEnrollmentOptions,
    observer?: BleDirectEnrollmentObserver,
  ): Promise<BleDirectEnrollmentResult> {
    return await this.enrollWorkflow(target,options,observer) as BleDirectEnrollmentResult;
  }
  async enrollUno(target:BleDirectTarget,options:BleDirectEnrollmentOptions,assertCurrent:()=>void,signal?:AbortSignal):Promise<{logicalDeviceId:string;next:'uno-wifi'}>{
    const started=performance.now();const wall=Date.now();let retired=false;let clearTemporary=()=>{};
    const check=()=>{assertCurrent();signal?.throwIfAborted();if(retired||performance.now()-started>=60000||Date.now()-wall>=60000)throw Error('UNO_SETUP_EXPIRED');};
    let closing:Promise<void>|undefined;const close=()=>closing??=Promise.resolve(this.link.disconnect());
    const bounded=async<T>(work:Promise<T>,cleanup=false):Promise<T>=>{
      let timer:ReturnType<typeof setTimeout>|undefined;let abort:()=>void=()=>{};
      try {return await Promise.race([work.then(v=>{if(!cleanup)check();return v;}),new Promise<T>((_,reject)=>{
        abort=()=>{retired=true;clearTemporary();void close().catch(()=>undefined);reject(Error('UNO_COMPLETION_UNKNOWN'));};
        timer=setTimeout(abort,Math.max(0,Math.floor(Math.min(60000-(performance.now()-started),60000-(Date.now()-wall)))));
        signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
      })]);}finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
    };
    const call=<T>(fn:()=>Promise<T>)=>{check();return bounded(Promise.resolve(fn()));};
    const link:BleDirectRecordLink={connect:t=>call(()=>{closing=undefined;return this.link.connect(t);}),waitForMode:(m,t,f)=>call(()=>this.link.waitForMode(m,t,f)),sendRecord:(r,t)=>call(()=>this.link.sendRecord(r,t)),receiveRecord:t=>call(()=>this.link.receiveRecord(t)),disconnect:()=>bounded(close(),true)};
    const api:BleEnrollmentApi={issue:r=>call(()=>this.api.issue(r)),commit:(a,b,c,d)=>call(()=>this.api.commit(a,b,c,d)),cancel:id=>call(()=>this.api.cancel(id))};
    const store=new Proxy(this.store,{get:(target,key)=>{const value=Reflect.get(target,key);return typeof value==='function'? (...args:unknown[])=>call(()=>value.apply(target,args)):value;}});
    const crypto=new Proxy(this.crypto,{get:(target,key)=>{const value=Reflect.get(target,key);return typeof value==='function'?(...args:unknown[])=>{check();const result=value.apply(target,args);return result instanceof Promise?bounded(result):result;}:value;}});
    check();return await bounded(new BleDirectClient(link,api,store,crypto).enrollWorkflow(target,options,undefined,{check,signal,setCleanup:clear=>{clearTemporary=clear;}})) as {logicalDeviceId:string;next:'uno-wifi'};
  }
  private async enrollWorkflow(target:BleDirectTarget,options:BleDirectEnrollmentOptions,observer?:BleDirectEnrollmentObserver,
    uno?:{check:()=>void;signal?:AbortSignal;setCleanup:(clear:()=>void)=>void}):Promise<BleDirectEnrollmentResult|{logicalDeviceId:string;next:'uno-wifi'}>{
    if (target.profile.mode !== BleApplicationMode.Provisioning) {
      throw new Error('BLE_DIRECT_PROVISIONING_MODE_REQUIRED');
    }
    const displayName = options.displayName.trim();
    if (!displayName || displayName !== options.displayName
      || displayName.includes('\0') || new TextEncoder().encode(displayName).length > 128) {
      throw new Error('BLE_DIRECT_DISPLAY_NAME_INVALID');
    }
    const pattern = provisioningNoisePattern(target.profile);
    if (pattern !== NoisePattern.Nn || options.psk) {
      throw new Error('BLE_DIRECT_PRODUCT_OOB_NOT_ENABLED');
    }

    let noise: NoiseNnInitiator | undefined;
    let controllerSecret: Uint8Array | undefined;
    let presenceKey: Uint8Array | undefined;
    let directSession: BleDirectSession | undefined;
    uno?.setCleanup(()=>{controllerSecret?.fill(0);presenceKey?.fill(0);noise?.clear();});
    try {
      await this.link.connect(target);
      noise = await NoiseNnInitiator.create(
        this.crypto, pattern, localSecureNoisePrologue(pattern), options.psk,
      );
      const firstMessage = await noise.writeInitiator(encodeBleEnrollmentHelloRequest());
      await this.link.sendRecord(encodeLocalSecureRecord(
        LocalSecureRecordType.InitiatorHandshake, firstMessage,
      ), INITIAL_HANDSHAKE_WRITE_TIMEOUT_MS);
      const responder = decodeLocalSecureRecord(
        await this.link.receiveRecord(), LocalSecureRecordType.ResponderHandshake,
      );
      const hello = decodeBleEnrollmentHelloResponse(await noise.readResponder(responder));
      if (!sameBytes(hello.setupSessionLocator, target.profile.modeLocator)
        || hello.securityProfile !== 1) {
        throw new Error('BLE_DIRECT_SETUP_CONTEXT_MISMATCH');
      }
      await this.cancelPending(hello.deviceInstanceId, hello.accessEpoch);

      const controllerId = this.crypto.random(16);
      controllerSecret = this.crypto.random(32);
      const intentId = this.crypto.random(16);
      const commitId = this.crypto.random(16);
      const secretDigest = await this.crypto.sha256(controllerSecret);
      const adminFingerprint = await this.crypto.adminFingerprint(controllerId, controllerSecret);
      const transcriptHash = noise.transcriptHash();
      const intent = await this.api.issue({
        requestId: intentId,
        displayName,
        deviceInstanceId: hello.deviceInstanceId,
        setupSessionId: hello.setupSessionId,
        setupTranscriptHash: transcriptHash,
        accessEpoch: hello.accessEpoch,
        controllerId,
        controllerSecretDigest: secretDigest,
        adminFingerprint,
        securityProfile: hello.securityProfile,
        serverKeyId: hello.serverKeyId,
        signatureAlgorithm: hello.signatureAlgorithm,
      });
      if (!sameBytes(intent.intentId, intentId)
        || intent.securityProfile !== hello.securityProfile
        || intent.serverKeyId !== hello.serverKeyId
        || intent.signatureAlgorithm !== hello.signatureAlgorithm) {
        throw new Error('BLE_DIRECT_INTENT_CONTEXT_MISMATCH');
      }
      const grant = decodeBleEnrollmentGrant(intent.grant);
      presenceKey = intent.presenceKey;
      const presenceKeyDigest = await this.crypto.sha256(presenceKey);
      this.validateGrant(
        grant, hello, transcriptHash, controllerId, secretDigest,
        intent.presenceKeyVersion, presenceKeyDigest,
      );
      presenceKeyDigest.fill(0);
      const expectedReceipt = await this.expectedReceipt(
        grant, controllerSecret, secretDigest,
      );
      let credential: BleControllerCredential = {
        ...(uno?{unoFirstSetup:true as const}:{}),
        state: 'pending',
        logicalDeviceId: intent.logicalDeviceId,
        deviceInstanceId: hello.deviceInstanceId,
        accessEpoch: hello.accessEpoch,
        controllerId,
        controllerSecret,
        credentialVersion: 1,
        permissions: grant.controllerPermissions,
        presenceKeys: [{
          state: 'current',
          accessEpoch: grant.accessEpoch,
          version: grant.presenceKeyVersion,
          key: presenceKey,
        }],
        intentId,
        commitId,
        receipt: expectedReceipt.encoded,
      };
      await this.store.save(credential);
      await observer?.pendingCredentialSaved(intent.logicalDeviceId);

      const encryptedRequest = await noise.encrypt(encodeBleEnrollmentRequest(
        intent.grant, controllerSecret, presenceKey,
      ));
      await this.link.sendRecord(encodeLocalSecureRecord(
        LocalSecureRecordType.Transport, encryptedRequest,
      ));
      const encryptedResponse = decodeLocalSecureRecord(
        await this.link.receiveRecord(), LocalSecureRecordType.Transport,
      );
      const receiptBytes = decodeBleEnrollmentResponse(await noise.decrypt(encryptedResponse));
      const receipt = decodeControllerMutationReceipt(receiptBytes);
      if (!constantTimeEqual(receipt.encoded, expectedReceipt.encoded)) {
        throw new Error('BLE_DIRECT_RECEIPT_MISMATCH');
      }

      noise.clear();
      noise = undefined;
      await this.link.disconnect();
      if(uno){
        uno.check();
        const wifiTarget=await this.link.waitForMode(BleApplicationMode.Provisioning,Math.max(1,Math.floor(10000)),candidate=>unoWifiProfile(candidate));
        uno.check();
        const proof=await new UnoWifiAdapter(this.link,uno.check,this.crypto).verifyPendingRoot(wifiTarget,credential,uno.signal);
        uno.check();
        if(!sameBytes(proof.deviceInstanceId,credential.deviceInstanceId)||!sameBytes(proof.controllerId,credential.controllerId)||proof.accessEpoch!==credential.accessEpoch||proof.credentialVersion!==1)throw Error('UNO_COMPLETION_ROOT_MISMATCH');
        const completion=snapshotUnoCompletion({type:'uno-wifi-admin-device-proof-v1',deviceProofVerified:true,
          deviceInstanceId:base64UrlEncode(proof.deviceInstanceId),setupSessionId:base64UrlEncode(proof.setupSessionId),
          setupSessionLocator:base64UrlEncode(proof.setupSessionLocator),noiseTranscriptHash:base64UrlEncode(proof.transcriptHash),
          controllerId:base64UrlEncode(proof.controllerId),accessEpoch:proof.accessEpoch,credentialVersion:1,permissions:15,
          clientNonce:base64UrlEncode(proof.clientNonce),deviceNonce:base64UrlEncode(proof.deviceNonce),purpose:proof.purpose,deviceProof:base64UrlEncode(proof.deviceProof)});
        credential={...credential,unoCompletion:completion};
        await this.store.save(credential);uno.check(); // Exact immutable snapshot before first HTTP.
        await this.commit(credential);uno.check();
        if(!this.store.activateUno)throw Error('UNO_ATOMIC_ACTIVATION_REQUIRED');
        await this.store.activateUno(credential,uno.check);uno.check();credential={...credential,state:'active'};
        return {logicalDeviceId:intent.logicalDeviceId,next:'uno-wifi'};
      }
      const directTarget = await this.link.waitForMode(
        BleApplicationMode.Direct,
        undefined,
        candidate => candidate.profile.wireVersion === 3
          && matchesBlePresenceLocator(presenceKey!, {
            deviceInstanceId: hello.deviceInstanceId,
            accessEpoch: grant.accessEpoch,
            presenceKeyVersion: grant.presenceKeyVersion,
          }, candidate.profile.modeLocator, this.crypto),
      );
      await this.link.connect(directTarget);
      directSession = await this.authenticate(intent.logicalDeviceId, credential);
      await this.commit(credential);
      credential = {
        ...credential,
        state: 'active',
      };
      await this.store.save(credential);
      await directSession.synchronize();
      controllerSecret.fill(0);
      controllerSecret = undefined;
      presenceKey.fill(0);
      presenceKey = undefined;
      return {
        logicalDeviceId: intent.logicalDeviceId,
        session: directSession,
      };
    } catch (error) {
      noise?.clear();
      controllerSecret?.fill(0);
      presenceKey?.fill(0);
      if (directSession) await directSession.close().catch(() => undefined);
      else await this.link.disconnect().catch(() => undefined);
      throw error;
    } finally {
      controllerSecret?.fill(0);presenceKey?.fill(0);
      try { this.link.finishBootstrap?.(); } catch { /* Optional carrier hint. */ }
    }
  }

  async connect(
    logicalDeviceId: string,
    target: BleDirectTarget,
    window?:{deadline:AdminTaskDeadline;signal:AbortSignal},
  ): Promise<BleDirectSession> {
    const check=()=>{if(window){window.signal.throwIfAborted();if(Date.now()>=window.deadline.wall||performance.now()>=window.deadline.monotonic)throw Error('TASK_DEADLINE_EXPIRED');}};
    check();
    const credential = await this.requireCredential(logicalDeviceId);
    let session: BleDirectSession | undefined;
    try {
      if (credential.state !== 'active') throw new Error('BLE_DIRECT_ENROLLMENT_PENDING');
      check();
      session = await this.connectWithCredential(credential, target);
      check();
      if(window)await session.synchronizeWithin(window.deadline,window.signal);
      else await session.synchronize();
      check();
      return session;
    } catch (error) {
      if (session) await session.close().catch(() => undefined);
      throw error;
    } finally {
      // synchronize() includes Manifest acceptance and fresh State. The native
      // link owns the optional hint, its deadline and generation/close fences.
      try { this.link.finishBootstrap?.(); } catch { /* Optional carrier hint. */ }
      clearBleControllerCredentialSecrets(credential);
    }
  }

  async connectEphemeral(
    logicalDeviceId: string,
    target: BleDirectTarget,
    credential: BleDirectAuthenticationCredential,
  ): Promise<BleDirectSession> {
    validateAuthenticationCredential(credential);
    try {
      const session = await this.connectWithCredential(
        { ...credential, logicalDeviceId }, target,
      );
      await session.synchronize();
      return session;
    } catch (error) {
      await this.link.disconnect().catch(() => undefined);
      throw error;
    } finally {
      try { this.link.finishBootstrap?.(); } catch { /* Optional carrier hint. */ }
    }
  }

  async resume(
    logicalDeviceId: string,
    target: BleDirectTarget,
  ): Promise<BleDirectEnrollmentResult> {
    let credential = await this.requireCredential(logicalDeviceId);
    let session: BleDirectSession | undefined;
    try {
      if(credential.unoFirstSetup||credential.unoCompletion)throw Error('UNO_COMPLETION_UNKNOWN_COORDINATION_REQUIRED');
      if (target.profile.mode !== BleApplicationMode.Direct) {
        throw new Error('BLE_DIRECT_RECOVERY_REQUIRES_INSTALLED_DEVICE');
      }
      session = await this.connectWithCredential(credential, target);
      await this.commit(credential);
      credential = { ...credential, state: 'active' };
      await this.store.save(credential);
      await session.synchronize();
      return {
        logicalDeviceId,
        session,
      };
    } catch (error) {
      if (session) await session.close().catch(() => undefined);
      else await this.link.disconnect().catch(() => undefined);
      throw error;
    } finally {
      try { this.link.finishBootstrap?.(); } catch { /* Optional carrier hint. */ }
      clearBleControllerCredentialSecrets(credential);
    }
  }

  /** User-triggered exact HTTP coordination. Never acquires a bearer or proves a new session. */
  async coordinateUno(logicalDeviceId:string,assertCurrent:()=>void,signal:AbortSignal):Promise<{logicalDeviceId:string;next:'uno-wifi'}>{
    const wall=Date.now(),mono=performance.now();let retired=false,credential:BleControllerCredential|undefined;
    const check=()=>{assertCurrent();signal.throwIfAborted();if(retired||Date.now()-wall>=15000||performance.now()-mono>=15000)throw Error('UNO_COORDINATION_UNKNOWN');};
    let timer:ReturnType<typeof setTimeout>|undefined,abort=()=>{};
    const operation=async()=>{
      try {
        check();const root=this.store.captureScope?.(logicalDeviceId);if(!root||!this.store.activateUno)throw Error('UNO_ATOMIC_ACTIVATION_REQUIRED');root();
        credential=await this.requireCredential(logicalDeviceId);check();root();
        if(credential.state!=='pending'||!credential.unoFirstSetup||!credential.unoCompletion)throw Error('UNO_COMPLETION_SNAPSHOT_REQUIRED');
        const exact={...credential,intentId:credential.intentId.slice(),commitId:credential.commitId.slice(),receipt:credential.receipt.slice(),unoCompletion:snapshotUnoCompletion(credential.unoCompletion)};
        await this.commit(exact);check();root();
        await this.store.activateUno(exact,()=>{check();root();});check();
        return {logicalDeviceId,next:'uno-wifi' as const};
      }finally{if(credential)clearBleControllerCredentialSecrets(credential);}
    };
    try{return await Promise.race([operation(),new Promise<never>((_,reject)=>{
      abort=()=>{retired=true;if(credential)clearBleControllerCredentialSecrets(credential);reject(Error('UNO_COORDINATION_UNKNOWN'));};
      timer=setTimeout(abort,15000);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
    })]);}finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
  }

  private async connectWithCredential(
    credential: BleDirectAuthenticationCredential & { logicalDeviceId: string },
    target: BleDirectTarget,
  ): Promise<BleDirectSession> {
    if (target.profile.mode !== BleApplicationMode.Direct) {
      throw new Error('BLE_DIRECT_TARGET_MISMATCH');
    }
    try {
      await this.link.connect(target);
      const session = await this.authenticate(credential.logicalDeviceId, credential);
      return session;
    } catch (error) {
      await this.link.disconnect().catch(() => undefined);
      throw error;
    }
  }

  private async authenticate(
    logicalDeviceId: string,
    credential: BleDirectAuthenticationCredential,
    registration?: { clientNonce: Uint8Array; check(): void; confirmed(context: DirectSecureContext): Promise<void> },
  ): Promise<BleDirectSession> {
    const checkScope = this.credentialScopes.get(credential);
    const checkTransport = (this.typedAdminTasksEnabled === true || this.networkMaintenanceEnabled === true) && checkScope && this.store.subscribeChanges
      ? this.link.captureGeneration?.() : undefined;
    const ordinary = credential as Partial<BleControllerCredential>;
    const eligibleTyped = !registration && this.typedAdminTasksEnabled === true && !!checkTransport && !!checkScope
      && ordinary.state === 'active' && ordinary.permissions === 15 && !ordinary.keyRotation
      && !ordinary.cloudContext;
    const checkRegisteredRoot = eligibleTyped && ordinary.source === 'access-registration'
      ? this.store.captureAccessRegistrationScope?.(credential as BleControllerCredential) : undefined;
    if (eligibleTyped && ordinary.source === 'access-registration' && !checkRegisteredRoot)
      throw Error('BLE_DIRECT_REGISTRATION_ROOT_REQUIRED');
    const requestTyped = eligibleTyped && ((ordinary.source ?? 'enrollment') === 'enrollment' || !!checkRegisteredRoot);
    const requestMaintenance = !registration && this.networkMaintenanceEnabled === true && !!checkTransport && !!checkScope
      && ordinary.state === 'active' && ordinary.permissions === 15 && !ordinary.keyRotation;
    const check = () => { registration?.check(); if (requestTyped || requestMaintenance) { checkTransport!(); checkScope!(); checkRegisteredRoot?.(); this.checkAccount?.(); } };
    check();
    // Read the physical MTU without activating it. ATT20 remains the carrier
    // throughout Method 2; only the subsequent authenticated Hello can change
    // packet size. Suppress unsolicited time requests until that exchange ends.
    const capacity = this.link.maxPacketSize && this.link.preparePacketNegotiation && this.link.applyPacketSize
      ? await this.link.maxPacketSize() : 20;
    check();
    const packetCapacity = Number.isInteger(capacity) && capacity >= 20 && capacity <= 244 ? capacity : 20;
    let sequence = 1;
    await this.link.sendRecord(makeBbp2Frame(
      Bbp2MessageKind.Hello, sequence, encodeDirectAppHelloBody('controller', 512, packetCapacity === 20),
    ));
    check();
    const helloFrame = parseBbp2Response(
      await this.link.receiveRecord(), Bbp2MessageKind.Hello, sequence,
    );
    check();
    let hello = decodeDirectDeviceHelloBody(helloFrame.body, 'controller');
    let maxFrameSize = Math.min(512, hello.maxFrameSize, hello.maxReassemblySize);

    const clientNonce = registration ? registration.clientNonce.slice() : this.crypto.random(16);
    sequence += 1;
    await this.link.sendRecord(makeBbp2Frame(
      Bbp2MessageKind.Authenticate,
      sequence,
      encodeControllerAuthInit(
        credential.controllerId,
        credential.accessEpoch,
        credential.credentialVersion,
        clientNonce,
      ),
    ));
    check();
    const challengeFrame = parseBbp2Response(
      await this.link.receiveRecord(), Bbp2MessageKind.AuthResult, sequence,
    );
    check();
    const challenge = decodeControllerAuthChallenge(challengeFrame.body);
    if (challenge.permissions !== credential.permissions) {
      throw new Error('BLE_DIRECT_AUTH_PERMISSIONS_MISMATCH');
    }
    const context: DirectSecureContext = {
      controllerId: credential.controllerId,
      domain: 2,
      accessEpoch: credential.accessEpoch,
      credentialVersion: credential.credentialVersion,
      permissions: challenge.permissions,
      clientNonce,
      deviceNonce: challenge.deviceNonce,
    };
    const expectedDeviceProof = await controllerAuthProof(
      this.crypto, credential.controllerSecret, context, 'device',
    );
    check();
    if (!constantTimeEqual(expectedDeviceProof, challenge.deviceProof)) {
      throw new Error('BLE_DIRECT_DEVICE_PROOF_INVALID');
    }
    const appProof = await controllerAuthProof(
      this.crypto, credential.controllerSecret, context, 'app',
    );
    check();
    sequence += 1;
    await this.link.sendRecord(makeBbp2Frame(
      Bbp2MessageKind.Authenticate,
      sequence,
      encodeControllerAuthProof(appProof),
    ));
    check();
    const authorizedFrame = parseBbp2Response(
      await this.link.receiveRecord(), Bbp2MessageKind.AuthResult, sequence,
    );
    decodeControllerAuthAuthorized(authorizedFrame.body);
    check();
    await registration?.confirmed(context);
    check();
    const secure = await DirectSecureInitiator.create(
      this.crypto, credential.controllerSecret, context,
    );
    try { check(); } catch (error) { secure.clear(); throw error; }
    if (packetCapacity > 20 || requestTyped || requestMaintenance) {
      try {
        if (packetCapacity > 20) this.link.preparePacketNegotiation!(packetCapacity);
        sequence += 1;
        const encryptedHello = await secure.encrypt(makeBbp2Frame(
          Bbp2MessageKind.Hello, sequence,
          encodeDirectAppHelloBody('controller', maxFrameSize, true, packetCapacity > 20 ? packetCapacity : undefined, true, requestTyped, requestMaintenance),
        ));
        check();
        await this.link.sendRecord(encryptedHello);
        check();
        const response = parseBbp2Response(await secure.decrypt(
          await this.link.receiveRecord(2000),
        ), Bbp2MessageKind.Hello, sequence);
        check(); hello = decodeDirectDeviceHelloBody(response.body, 'controller', requestTyped, requestMaintenance);
        const accepted = hello.blePacketSize ?? 20;
        if (accepted > packetCapacity) throw Error('BLE_DIRECT_PACKET_NEGOTIATION_INVALID');
        if (packetCapacity > 20) this.link.applyPacketSize!(accepted);
        maxFrameSize = Math.min(maxFrameSize, hello.maxFrameSize, hello.maxReassemblySize);
      } catch (error) {
        secure.clear();
        this.link.rememberPacketFallback?.();
        // Missing/legacy capability is a successful ATT20 answer. A timeout,
        // invalid authenticated answer or send failure is not safe to ignore.
        throw error;
      }
    }
    try { check(); } catch (error) { secure.clear(); throw error; }
    let channel: BleDirectSecureChannel | undefined;
    const retirementOwner = requestTyped || requestMaintenance ? this.link.captureRetirementOwner?.() : undefined;
    if ((requestTyped || requestMaintenance) && !retirementOwner) { secure.clear(); throw Error('BLE_DIRECT_RETIREMENT_OWNER'); }
    // Explicit forwarding keeps every channel close (including receive failure)
    // tied to this acquisition rather than the mutable link's current target.
    const channelLink: BleDirectRecordLink = retirementOwner ? {
      connect: target => this.link.connect(target),
      waitForMode: (mode, timeout, matcher) => this.link.waitForMode(mode, timeout, matcher),
      sendRecord: (record, timeout) => { retirementOwner.assertOwned(); return this.link.sendRecord(record, timeout); },
      receiveRecord: timeout => { retirementOwner.assertOwned(); return this.link.receiveRecord(timeout); },
      disconnect: () => retirementOwner.close(),
      ...(this.link.maxPacketSize ? {maxPacketSize: () => this.link.maxPacketSize!()} : {}),
      ...(this.link.preparePacketNegotiation ? {preparePacketNegotiation: (size:number) => this.link.preparePacketNegotiation!(size)} : {}),
      ...(this.link.applyPacketSize ? {applyPacketSize: (size:number) => this.link.applyPacketSize!(size)} : {}),
      ...(this.link.rememberPacketFallback ? {rememberPacketFallback: () => this.link.rememberPacketFallback!()} : {}),
      ...(this.link.finishBootstrap ? {finishBootstrap: () => this.link.finishBootstrap!()} : {}),
    } : this.link;
    const binding = requestTyped ? secure.copyRegistrationBinding() : undefined;
    const holder = requestTyped ? createAdminTaskPrivateHolder({
      secret:credential.controllerSecret, binding:binding!, deviceInstanceId:ordinary.deviceInstanceId!, crypto:this.crypto, checkCurrent:check,
      peer:{deviceInstanceId:base64UrlEncode(ordinary.deviceInstanceId!),controllerId:base64UrlEncode(credential.controllerId),domain:2,
        accessEpoch:credential.accessEpoch,credentialVersion:credential.credentialVersion,permissions:15,
        transportId:base64UrlEncode(this.crypto.random(16)),sessionId:base64UrlEncode(binding!),generation:++this.typedConnectionGeneration},
      readBinding: () => secure.copyRegistrationBinding(),
      retire: () => {
        if (!channel) return Promise.reject(Error('BLE_DIRECT_RETIREMENT_OWNER'));
        return channel.close();
      },
      subscribeCredentialChange: close => {
        return this.store.subscribeChanges!(logicalDeviceId, close);
      },
    }) : undefined;
    binding?.fill(0);
    channel = new BleDirectSecureChannel(
      logicalDeviceId,
      channelLink,
      secure,
      maxFrameSize,
      sequence,
      holder?.port,
    );
    const session = new BleDirectSession(channel, undefined, 6000, { permissions: challenge.permissions, features: hello.features, maxFrameSize },
    hello.manifest && this.loadManifest ? {
      hello: hello.manifest, load: () => this.loadManifest!(logicalDeviceId),
    } : undefined, requestMaintenance && (hello.features & DIRECT_FEATURE_NETWORK_MAINTENANCE) !== 0 && maxFrameSize >= 127);
    if (holder) {
      this.taskHolders.set(session, holder);
      const detach = session.subscribeClosed(() => { holder.close(); this.taskHolders.delete(session); detach(); });
    }
    return session;
  }

  private async expectedReceipt(
    grant: ReturnType<typeof decodeBleEnrollmentGrant>,
    controllerSecret: Uint8Array,
    secretDigest: Uint8Array,
  ): Promise<ControllerMutationReceipt> {
    const partial: ControllerMutationReceipt = {
      encoded: new Uint8Array(),
      operation: 1,
      grantId: grant.grantId,
      deviceInstanceId: grant.deviceInstanceId,
      accessEpoch: grant.accessEpoch,
      controllerId: grant.controllerId,
      credentialVersion: 1,
      permissions: grant.controllerPermissions,
      secretDigest,
      proofKind: 1,
      proof: new Uint8Array(),
    };
    partial.proof = await this.crypto.hmac(
      controllerSecret, encodeControllerReceiptTranscript(partial),
    );
    partial.encoded = encodeControllerMutationReceipt(partial);
    return partial;
  }

  private validateGrant(
    grant: ReturnType<typeof decodeBleEnrollmentGrant>,
    hello: ReturnType<typeof decodeBleEnrollmentHelloResponse>,
    transcriptHash: Uint8Array,
    controllerId: Uint8Array,
    secretDigest: Uint8Array,
    presenceKeyVersion: number,
    presenceKeyDigest: Uint8Array,
  ): void {
    if (!sameBytes(grant.deviceInstanceId, hello.deviceInstanceId)
      || !sameBytes(grant.setupSessionId, hello.setupSessionId)
      || !sameBytes(grant.setupTranscriptHash, transcriptHash)
      || grant.accessEpoch !== hello.accessEpoch
      || !sameBytes(grant.controllerId, controllerId)
      || !sameBytes(grant.controllerSecretDigest, secretDigest)
      || grant.presenceKeyVersion !== presenceKeyVersion
      || !sameBytes(grant.presenceKeyDigest, presenceKeyDigest)
      || grant.securityProfile !== hello.securityProfile
      || grant.serverKeyId !== hello.serverKeyId
      || grant.signatureAlgorithm !== hello.signatureAlgorithm) {
      throw new Error('BLE_DIRECT_GRANT_CONTEXT_MISMATCH');
    }
  }

  private async commit(credential: BleControllerCredential): Promise<void> {
    const result = await this.api.commit(
      credential.intentId, credential.commitId, credential.receipt,...(credential.unoCompletion?[credential.unoCompletion] as const:[]),
    );
    if (result.logicalDeviceId !== credential.logicalDeviceId
      || result.accessEpoch !== credential.accessEpoch
      || (credential.presenceKeys !== undefined
        && result.presenceKeyVersion !== credential.presenceKeys.find(
          value => value.state === 'current',
        )?.version)
      || !sameBytes(result.controllerId, credential.controllerId)
      || result.state !== 'active') {
      throw new Error('BLE_DIRECT_COMMIT_CONTEXT_MISMATCH');
    }
  }

  private async cancelPending(deviceInstanceId: Uint8Array, setupEpoch: number): Promise<void> {
    const credential = await this.store.findPending(deviceInstanceId);
    if (!credential) return;
    if(credential.unoFirstSetup||credential.unoCompletion){clearBleControllerCredentialSecrets(credential);throw Error('UNO_COMPLETION_UNKNOWN_COORDINATION_REQUIRED');}
    try {
      let result;
      try {
        result = await this.api.cancel(credential.intentId);
      } catch (error) {
        // Only an explicit server retirement plus a new Provisioning epoch can
        // discard this old pending checkpoint. A commit/network failure cannot.
        if (!(error instanceof GatewayHttpError) || error.httpStatus !== 410
          || error.code !== 'DEVICE_V2_BLE_ENROLLMENT_DEVICE_RETIRED'
          || setupEpoch === credential.accessEpoch) throw error;
        await this.store.remove(credential.logicalDeviceId);
        return;
      }
      if (!sameBytes(result.intentId, credential.intentId)
        || result.logicalDeviceId !== credential.logicalDeviceId
        || !sameBytes(result.deviceInstanceId, credential.deviceInstanceId)
        || result.accessEpoch !== credential.accessEpoch
        || !sameBytes(result.controllerId, credential.controllerId)) {
        throw new Error('BLE_DIRECT_CANCEL_CONTEXT_MISMATCH');
      }
      await this.store.remove(credential.logicalDeviceId);
    } finally {
      clearBleControllerCredentialSecrets(credential);
    }
  }

  private async requireCredential(logicalDeviceId: string): Promise<BleControllerCredential> {
    const scope = this.typedAdminTasksEnabled === true || this.networkMaintenanceEnabled === true
      ? this.store.captureScope?.(logicalDeviceId) : undefined;
    const credential = await this.store.load(logicalDeviceId);
    if (!credential) throw new Error('BLE_DIRECT_CREDENTIAL_NOT_FOUND');
    try { scope?.(); } catch (error) { clearBleControllerCredentialSecrets(credential); throw error; }
    if (scope) this.credentialScopes.set(credential, scope);
    return credential;
  }
}

export interface BleDirectAuthenticationCredential {
  accessEpoch: number;
  controllerId: Uint8Array;
  controllerSecret: Uint8Array;
  credentialVersion: number;
  permissions: number;
}

function validateAuthenticationCredential(value: BleDirectAuthenticationCredential): void {
  if (!Number.isSafeInteger(value.accessEpoch) || value.accessEpoch < 1
    || value.accessEpoch > 0xffffffff
    || !Number.isSafeInteger(value.credentialVersion) || value.credentialVersion < 1
    || value.credentialVersion > 0xffffffff
    || !Number.isSafeInteger(value.permissions) || value.permissions < 1
    || value.permissions > 0x0f
    || value.controllerId.length !== 16 || !value.controllerId.some(byte => byte !== 0)
    || value.controllerSecret.length !== 32
    || !value.controllerSecret.some(byte => byte !== 0)) {
    throw new Error('BLE_DIRECT_AUTH_CREDENTIAL_INVALID');
  }
}
