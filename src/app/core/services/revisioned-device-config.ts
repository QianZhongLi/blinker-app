export interface DeviceConfigCacheStorage {
  get(key: string): Promise<any>;
  set(key: string, value: any): Promise<any>;
  remove(key: string): Promise<any>;
  keys(): Promise<string[]>;
}

export type RevisionedConfigSource = 'cache' | 'remote' | 'stale-cache' | 'empty' | 'superseded';

export interface RevisionedConfigResult<T> {
  config: T;
  source: RevisionedConfigSource;
  remoteAttempted: boolean;
  error?: any;
}

export const DEVICE_CONFIG_CACHE_NAMESPACE = 'device-config-cache:v3';

export function getDeviceConfigCacheKey(accountId: string, deviceId: string): string {
  return `${DEVICE_CONFIG_CACHE_NAMESPACE}:${accountId || 'anonymous'}:${deviceId || ''}`;
}

export function getAccountDeviceConfigCachePrefix(accountId: string): string {
  return `${DEVICE_CONFIG_CACHE_NAMESPACE}:${accountId || 'anonymous'}:`;
}

export function getLegacyDeviceConfigCacheKey(deviceId: string): string {
  return `device-config-cache:${deviceId || ''}`;
}

export function isExactDeviceConfigCacheHit(expectedRevision: any, cached: any): boolean {
  const expected = String(expectedRevision || '');
  return !!expected
    && String(cached?.layouterRevision || '') === expected
    && typeof cached?.layouter === 'string';
}

export async function resolveRevisionedDeviceConfig<T extends Record<string, any>>(options: {
  expectedRevision?: any;
  cached?: T | null;
  fetchRemote: () => Promise<T>;
  isCurrent?: () => boolean;
}): Promise<RevisionedConfigResult<T>> {
  const cached = (options.cached || {}) as T;
  if (isExactDeviceConfigCacheHit(options.expectedRevision, cached)) {
    return { config: cached, source: 'cache', remoteAttempted: false };
  }

  try {
    const remote = await options.fetchRemote();
    if (options.isCurrent && !options.isCurrent()) {
      return { config: cached, source: 'superseded', remoteAttempted: true };
    }
    return { config: remote || ({} as T), source: 'remote', remoteAttempted: true };
  } catch (error) {
    const hasCachedConfig = !!cached && Object.keys(cached).length > 0;
    return {
      config: cached,
      source: hasCachedConfig ? 'stale-cache' : 'empty',
      remoteAttempted: true,
      error
    };
  }
}

export async function clearDeviceConfigCacheEntries(
  storage: DeviceConfigCacheStorage,
  accountId: string,
  deviceId: string
): Promise<number> {
  const keys = [
    getDeviceConfigCacheKey(accountId, deviceId),
    getLegacyDeviceConfigCacheKey(deviceId)
  ];
  await Promise.all(keys.map(key => storage.remove(key)));
  return keys.length;
}

export async function clearAccountDeviceConfigCacheEntries(
  storage: DeviceConfigCacheStorage,
  accountId: string
): Promise<number> {
  const prefix = getAccountDeviceConfigCachePrefix(accountId);
  const keys = (await storage.keys())
    .filter(key => typeof key === 'string' && key.indexOf(prefix) === 0);
  await Promise.all(keys.map(key => storage.remove(key)));
  return keys.length;
}
