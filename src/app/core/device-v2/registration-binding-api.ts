import { HttpClient, HttpContext } from '@angular/common/http';
import { firstValueFrom, fromEvent, takeUntil, timeout } from 'rxjs';
import { API } from '../../configs/api.config';
import { GATEWAY_NO_AUTH_REPLAY } from '../injectable/server.interceptor';
import { isLogicalDeviceReferenceId } from '../protocol/device-v2/logical-device-reference';
import { parseRegistrationBindingRead, RegistrationBindingRead } from './registration-binding-contract';

export class HttpRegistrationBindingApi {
  constructor(private readonly http: HttpClient) {}
  async read(id: string, signal: AbortSignal): Promise<RegistrationBindingRead> {
    signal.throwIfAborted();
    if (!isLogicalDeviceReferenceId(id)) throw Error('REGISTRATION_BINDING_READ_INVALID');
    const response = await firstValueFrom(this.http.get<{ status: number; data: unknown }>(API.DEVICE_V2.REGISTRATION_BINDING(id),
      { observe: 'response', context: new HttpContext().set(GATEWAY_NO_AUTH_REPLAY, true) })
      .pipe(timeout(15000), takeUntil(fromEvent(signal, 'abort'))));
    signal.throwIfAborted();
    if (response.status !== 200 || response.body?.status !== 200
      || !response.headers.get('Cache-Control')?.toLowerCase().split(',').some(value => value.trim() === 'no-store'))
      throw Error('REGISTRATION_BINDING_READ_INVALID');
    return parseRegistrationBindingRead(response.body.data, id);
  }
}
