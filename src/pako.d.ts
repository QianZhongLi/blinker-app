declare module 'pako' {
  export function deflateRaw(data: string | Uint8Array, options?: any): Uint8Array;
  export function inflateRaw(data: Uint8Array, options?: any): Uint8Array | string;
}
