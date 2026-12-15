import { base64UrlDecode } from '../base64url';
export interface UnoCompletion {
  type:'uno-wifi-admin-device-proof-v1';deviceProofVerified:true;
  deviceInstanceId:string;setupSessionId:string;setupSessionLocator:string;noiseTranscriptHash:string;
  controllerId:string;accessEpoch:number;credentialVersion:1;permissions:15;
  clientNonce:string;deviceNonce:string;purpose:1|2;deviceProof:string;
}
export function snapshotUnoCompletion(input:UnoCompletion):Readonly<UnoCompletion>{
  const sizes={deviceInstanceId:16,setupSessionId:16,setupSessionLocator:8,noiseTranscriptHash:32,controllerId:16,clientNonce:16,deviceNonce:16,deviceProof:32};
  const keys=[...Object.keys(sizes),'type','deviceProofVerified','accessEpoch','credentialVersion','permissions','purpose'].sort();
  const d=Object.getOwnPropertyDescriptors(input);
  if(Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k]!, 'value')))throw Error('UNO_COMPLETION_SHAPE');
  const copy=Object.fromEntries(keys.map(k=>[k,d[k]!.value])) as unknown as UnoCompletion;
  if(copy.type!=='uno-wifi-admin-device-proof-v1'||copy.deviceProofVerified!==true||copy.credentialVersion!==1||copy.permissions!==15||![1,2].includes(copy.purpose)||!Number.isInteger(copy.accessEpoch)||copy.accessEpoch<1||copy.accessEpoch>0xffffffff)throw Error('UNO_COMPLETION_SHAPE');
  for(const [key,size]of Object.entries(sizes)){const b=base64UrlDecode(copy[key as keyof typeof sizes],size);if(!b.some(x=>x!==0))throw Error('UNO_COMPLETION_ZERO');}
  return Object.freeze(copy);
}
