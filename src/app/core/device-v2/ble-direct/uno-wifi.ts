import { BleDirectCrypto, NoiseNnInitiator, NoisePattern, concatBytes, constantTimeEqual } from './crypto';
import type { BleControllerCredential } from './credential-store';
import type { BleDirectRecordLink, BleDirectTarget } from './transport';
import { LocalSecureRecordType, encodeLocalSecureRecord, decodeLocalSecureRecord, localSecureNoisePrologue } from './wire';

const text = new TextEncoder();
const need = (ok: unknown, code: string): void => { if (!ok) throw Error(code); };
const u32 = (n: number): Uint8Array => { need(Number.isInteger(n) && n > 0 && n <= 0xffffffff, 'UNO_UINT'); const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,n,false);return b; };
const nz = (b: Uint8Array, n: number): boolean => b.length===n && b.some(v=>v!==0);
export interface UnoWifiNetwork { auth: 0|1|2|3; hidden: boolean; ssid: Uint8Array; credential: Uint8Array; }
export interface UnoPendingRootProof {
  readonly kind:'uno-pending-root-proof-v1';
  readonly deviceInstanceId:Uint8Array; readonly controllerId:Uint8Array;
  readonly accessEpoch:number; readonly credentialVersion:number;
  readonly setupSessionId:Uint8Array; readonly transcriptHash:Uint8Array;
  readonly setupSessionLocator:Uint8Array;readonly clientNonce:Uint8Array;readonly deviceNonce:Uint8Array;readonly deviceProof:Uint8Array;readonly purpose:1;
}
export function unoWifiProfile(target: BleDirectTarget): boolean {
  return target.profile.mode===1 && target.profile.wireVersion===1 && target.profile.capabilities===139 && nz(target.profile.modeLocator,8);
}
export function unoNetworkBytes(n: UnoWifiNetwork): Uint8Array {
  need([0,1,2,3].includes(n.auth) && typeof n.hidden==='boolean' && n.ssid.length>0 && n.ssid.length<=32 && !n.ssid.includes(0),'UNO_NETWORK');
  const p=n.credential, printable=p.every(v=>v>=32&&v<=126);
  need(n.auth===0 ? p.length===0 : n.auth===2 ? printable&&p.length>=1&&p.length<=63 :
    (printable&&p.length>=8&&p.length<=63)||(n.auth===1&&p.length===64&&p.every(v=>(v>=48&&v<=57)||(v>=65&&v<=70)||(v>=97&&v<=102))), 'UNO_NETWORK');
  return concatBytes(Uint8Array.of(n.auth,n.hidden?1:0,n.ssid.length,p.length),n.ssid,p);
}
export function unoEnvelope(op: number, id: number, body: Uint8Array=new Uint8Array()): Uint8Array { return concatBytes(Uint8Array.of(1,op),u32(id),body); }
export function unoContext(hello: Uint8Array, transcript: Uint8Array, purpose: 1|2, clientNonce: Uint8Array): Uint8Array {
  need(hello.length===84&&nz(transcript,32)&&nz(clientNonce,16),'UNO_CONTEXT');
  return concatBytes(Uint8Array.of(1,purpose),hello.slice(0,56-16),transcript,hello.slice(40,56),Uint8Array.of(2),hello.slice(56,68),clientNonce,hello.slice(68,84));
}
/** One owned physical window, no enrollment, no mutation retries, no cloud grant. */
export class UnoWifiAdapter {
  private static readonly unknownLinks=new WeakSet<BleDirectRecordLink>();
  private running=false;
  private consumed=false;
  constructor(private readonly link: BleDirectRecordLink, private readonly assertCurrent: ()=>void,
    private readonly crypto=new BleDirectCrypto(), private readonly now=()=>performance.now()) {}
  async configure(target: BleDirectTarget, credential: BleControllerCredential, purpose: 1|2, network: UnoWifiNetwork,
    signal?: AbortSignal): Promise<{state:'committed'; journalOnly:true}> {
    return await this.execute(target,credential,purpose,network,signal,false) as {state:'committed';journalOnly:true};
  }
  /** Only proves an installed pending root. No network input or mutation API. */
  async verifyPendingRoot(target:BleDirectTarget,credential:BleControllerCredential,signal?:AbortSignal):Promise<UnoPendingRootProof> {
    return await this.execute(target,credential,1,undefined,signal,true) as UnoPendingRootProof;
  }
  private async execute(target:BleDirectTarget,credential:BleControllerCredential,purpose:1|2,network:UnoWifiNetwork|undefined,
    signal:AbortSignal|undefined,pendingOnly:boolean):Promise<{state:'committed';journalOnly:true}|UnoPendingRootProof> {
    need(!this.running&&!this.consumed&&!UnoWifiAdapter.unknownLinks.has(this.link),'UNO_BUSY'); this.running=true;this.consumed=true;
    const started=this.now();let last=started;let noise: NoiseNnInitiator|undefined;let profile:Uint8Array|undefined;
    let retired=false, release:Promise<void>|undefined;
    const closeOnce=():Promise<void>=>release??=Promise.resolve().then(()=>this.link.disconnect());
    const secret=credential.controllerSecret.slice(), instance=credential.deviceInstanceId.slice(),admin=credential.controllerId.slice();
    const epoch=credential.accessEpoch, version=credential.credentialVersion;
    const check=()=>{need(!retired,'UNO_RETIRED');this.assertCurrent();signal?.throwIfAborted();const n=this.now();need(Number.isFinite(n)&&n>=last&&n-started<60000,'UNO_EXPIRED');last=n;
      need(credential.state===(pendingOnly?'pending':'active')&&credential.permissions===15&&credential.accessEpoch===epoch&&credential.credentialVersion===version&&constantTimeEqual(credential.controllerSecret,secret)&&constantTimeEqual(credential.controllerId,admin)&&constantTimeEqual(credential.deviceInstanceId,instance),'UNO_ROOT_CHANGED');};
    // A race retires logical authority, never asserts native settlement/release.
    const bounded=<T>(work:Promise<T>, cleanup=false):Promise<T>=>new Promise((resolve,reject)=>{
      let done=false;const finish=(error:unknown,value?:T)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);if(error){retired=true;UnoWifiAdapter.unknownLinks.add(this.link);reject(error);}else resolve(value as T);};
      const abort=()=>finish(Error('UNO_CANCELLED_UNKNOWN'));
      const left=Math.floor(60000-(this.now()-started));
      const timer=setTimeout(()=>finish(Error(cleanup?'UNO_RELEASE_UNKNOWN':'UNO_DEADLINE_UNKNOWN')),Math.max(0,left));
      work.then(v=>finish(null,v),e=>finish(e));
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted)abort();else if(left<1)finish(Error(cleanup?'UNO_RELEASE_UNKNOWN':'UNO_DEADLINE_UNKNOWN'));
    });
    const wait=async<T>(work:Promise<T>):Promise<T>=>{const v=await bounded(work);check();return v;};
    const portTimeout=():number=>{check();const remaining=Math.floor(60000-(last-started));need(remaining>=1,'UNO_EXPIRED');return remaining;};
    try {
      need(unoWifiProfile(target)&&[1,2].includes(purpose)&&nz(secret,32)&&nz(instance,16)&&nz(admin,16)&&epoch>0&&version>0,'UNO_ADMISSION');check();
      const opening=this.link.connect(target);
      // A late opening never resumes the protocol. It requests only this link's
      // existing close owner, whose unresolved acquisition stays quarantined.
      void opening.then(()=>{if(retired)void closeOnce().catch(()=>undefined);},()=>undefined);
      await wait(opening);
      noise=await wait(NoiseNnInitiator.create(this.crypto,NoisePattern.Nn,localSecureNoisePrologue(NoisePattern.Nn)));
      const first=await wait(noise.writeInitiator(unoEnvelope(1,1)));
      await wait(this.link.sendRecord(encodeLocalSecureRecord(LocalSecureRecordType.InitiatorHandshake,first),portTimeout()));
      const responder=decodeLocalSecureRecord(await wait(this.link.receiveRecord(portTimeout())),LocalSecureRecordType.ResponderHandshake);
      const response=await wait(noise.readResponder(responder));
      const decode=(r:Uint8Array,op:number,id:number,length:number)=>{need(r.length===length+6&&constantTimeEqual(r.slice(0,6),unoEnvelope(op|128,id)),'UNO_RESPONSE');return r.slice(6);};
      const hello=decode(response,1,1,84),view=new DataView(hello.buffer,hello.byteOffset,hello.byteLength);
      need(constantTimeEqual(hello.slice(0,16),instance)&&nz(hello.slice(16,32),16)&&constantTimeEqual(hello.slice(32,40),target.profile.modeLocator)&&constantTimeEqual(hello.slice(40,56),admin)&&view.getUint32(56)===epoch&&view.getUint32(60)===version&&view.getUint32(64)===15&&nz(hello.slice(68),16),'UNO_HELLO');
      const context=unoContext(hello,noise.transcriptHash(),purpose,this.crypto.random(16));
      let id=1;
      const exchange=async(op:number,body:Uint8Array,length:number)=>{check();const seq=++id;const cipher=await wait(noise!.encrypt(unoEnvelope(op,seq,body)));
        await wait(this.link.sendRecord(encodeLocalSecureRecord(LocalSecureRecordType.Transport,cipher),portTimeout()));
        const r=decodeLocalSecureRecord(await wait(this.link.receiveRecord(portTimeout())),LocalSecureRecordType.Transport);
        return decode(await wait(noise!.decrypt(r)),op,seq,length);};
      const proof=await exchange(2,concatBytes(Uint8Array.of(purpose),context.slice(103,119)),32);
      const expected=await wait(this.crypto.hmac(secret,text.encode('BLINKER-UNO-WIFI-ADMIN-DEVICE/1'),context));
      need(constantTimeEqual(proof,expected),'UNO_DEVICE_PROOF');expected.fill(0);
      if(pendingOnly){const result:UnoPendingRootProof={kind:'uno-pending-root-proof-v1',deviceInstanceId:instance.slice(),controllerId:admin.slice(),accessEpoch:epoch,credentialVersion:version,setupSessionId:hello.slice(16,32),transcriptHash:noise.transcriptHash(),setupSessionLocator:hello.slice(32,40),clientNonce:context.slice(103,119),deviceNonce:hello.slice(68,84),deviceProof:proof.slice(),purpose:1};context.fill(0);return result;}
      // Only now derive password digest or transmit credentials.
      need(network!==undefined,'UNO_NETWORK_REQUIRED');profile=unoNetworkBytes(network!);const digest=await wait(this.crypto.sha256(profile));
      const appProof=await wait(this.crypto.hmac(secret,text.encode('BLINKER-UNO-WIFI-ADMIN-APP/1'),context,digest));
      await exchange(3,concatBytes(digest,appProof),0);appProof.fill(0);digest.fill(0);context.fill(0);
      await exchange(4,profile,0);profile.fill(0);
      const pending=await exchange(5,new Uint8Array(),1);need(pending[0]===2,'UNO_APPLY_UNKNOWN');
      for(let count=0;count<120;count++) {const status=await exchange(6,new Uint8Array(),2);if(status[0]===4&&status[1]===0)return {state:'committed',journalOnly:true};
        need((status[0]===2||status[0]===3)&&status[1]===0,'UNO_COMMIT_UNKNOWN');await wait(new Promise<void>(resolve=>setTimeout(resolve,250)));}
      throw Error('UNO_STATUS_UNKNOWN');
    } finally {
      profile?.fill(0);noise?.clear();
      try {
        await bounded(closeOnce(),true);
        // Do not publish a pre-cleanup success under a retired account/root.
        check();
      } finally {secret.fill(0);this.running=false;}
    }
  }
}
