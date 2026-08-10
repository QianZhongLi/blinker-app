import { Injectable } from '@angular/core';
import { DeviceProtocolService } from './device-protocol.service';
import { Storage } from '@ionic/storage';
import { DeviceService } from './device.service';

interface LocalHistoryCoverage {
    fromSec: number;
    toSec: number;
}

interface LocalHistoryPoint {
    date: number;
    value: number;
}

interface LocalRawHistoryCache {
    version: number;
    deviceName: string;
    updatedAt: number;
    schema: any;
    coverage: LocalHistoryCoverage[];
    sourceCoverage: {
        local: LocalHistoryCoverage[];
        cloud: LocalHistoryCoverage[];
    };
    records: any[];
    live: Record<string, LocalHistoryPoint[]>;
}

const LOCAL_RAW_HISTORY_CACHE_VERSION = 3;

@Injectable({
    providedIn: 'root'
})
export class CloudStorageService {

    constructor(
        private deviceProtocolService: DeviceProtocolService,
        private storage: Storage,
        private deviceService: DeviceService
    ) {
        this.requestPersistentStorage();
    }

    intervalTime = 300000;
    private localRawCacheMemory: Record<string, LocalRawHistoryCache> = {};
    private localRawCacheLoadPromises: Record<string, Promise<LocalRawHistoryCache>> = {};
    private localRawCacheWriteTimers: Record<string, any> = {};
    private localRangePullPromises: Record<string, Promise<boolean>> = {};

    async getTimeSeriesData(device, datakey, quickCode = ''): Promise<boolean> {
        this.ensureHistoryBucket(device, datakey);
        if (!this.deviceService.isAppForeground()) {
            const cached = device?.data?.['history']?.[datakey]?.[quickCode];
            return Array.isArray(cached) && cached.length > 0;
        }
        const resolvedDataKey = this.deviceProtocolService.resolveHistoryFieldName(device, datakey);
        const storageTarget = this.getStorageTarget(device, resolvedDataKey);

        if (storageTarget) {
            return this.refreshMqttRawTimeSeriesData(
                device,
                datakey,
                resolvedDataKey,
                quickCode,
                storageTarget
            );
        }

        const memoryRecords = device.data['history'][datakey][quickCode];
        const memoryMeta = this.getMemoryMeta(device, datakey, quickCode);
        if (Array.isArray(memoryRecords) && this.isFresh(memoryMeta?.updatedAt)) {
            return true;
        }

        const cached = await this.readHistoryCache(device, datakey, quickCode);
        if (cached) {
            device.data['history'][datakey][quickCode] = cached.records;
            this.setMemoryMeta(device, datakey, quickCode, cached.updatedAt);
            if (cached.schema && !device.data['tlvSchema']) {
                device.data['tlvSchema'] = cached.schema;
            }

            if (this.isFresh(cached.updatedAt)) {
                return true;
            }

            if (cached.records.length > 0) {
                return true;
            }
        }

        return false;
    }

    private async refreshMqttRawTimeSeriesData(
        device,
        requestedKey,
        resolvedKey,
        quickCode: string,
        storageTarget: 'local' | 'cloud' | 'both'
    ): Promise<boolean> {
        const range = this.quickCodeRange(quickCode);
        const cache = await this.readLocalRawHistoryCache(device);
        this.ensureSourceCoverage(cache);
        const deviceTone = this.deviceService.getDeviceStatusTone(device);
        const sources: Array<'local' | 'cloud'> = storageTarget === 'local'
            ? ['local']
            : storageTarget === 'cloud'
                ? ['cloud']
                : ['cloud', 'local'];
        this.hydrateCachedRawTimeSeries(
            device,
            requestedKey,
            resolvedKey,
            quickCode,
            cache,
            sources,
            range
        );
        const localReachable = deviceTone === 'green'
            || deviceTone === 'blue'
            || deviceTone === 'yellow';
        let requestSucceeded = false;
        let latestPullFailed = false;

        try {
            for (const source of sources) {
                const uncoveredRanges = this.getMissingCoverage(
                    cache.sourceCoverage[source],
                    range
                );
                const missingRanges = uncoveredRanges.filter(item => {
                    const isRecentLiveTail = item.toSec === range.toSec
                        && item.toSec - item.fromSec <= 30;
                    return !isRecentLiveTail || (deviceTone !== 'green' && deviceTone !== 'blue');
                });

                if (missingRanges.length === 0) {
                    requestSucceeded = true;
                    continue;
                }

                if (source === 'local' && !localReachable) {
                    latestPullFailed = true;
                    continue;
                }

                let sourceSucceeded = true;
                for (const missing of missingRanges) {
                    const success = await this.pullMissingRawRange(
                        device,
                        cache,
                        missing,
                        resolvedKey,
                        source
                    );
                    if (!success) {
                        sourceSucceeded = false;
                        latestPullFailed = true;
                    }
                }
                requestSucceeded = requestSucceeded || sourceSucceeded;
            }
        } catch (error) {
            latestPullFailed = true;
            console.warn('MQTT TLV history refresh failed', error);
        }

        cache.schema = device.data['tlvSchema'] || cache.schema || null;
        cache.updatedAt = Date.now();
        await this.writeLocalRawHistoryCache(device, cache);

        const sourceSet = new Set(sources);
        const sourceRecords = cache.records.filter(record =>
            sourceSet.has(this.readHistoryRecordSource(record))
        );
        const decodedRecords = this.deviceProtocolService.decodeHistoryRecords(
            sourceRecords,
            cache.schema || device.data['tlvSchema'] || null,
            resolvedKey
        );
        const allPoints = this.mergeHistoryPoints(
            decodedRecords,
            cache.live[resolvedKey] || []
        );
        let displayRange = range;
        let records = this.filterByRange(allPoints, displayRange);
        let fallbackToLatest = false;
        if ((latestPullFailed || records.length === 0) && allPoints.length > 0) {
            const latestDate = this.latestPointDate(allPoints);
            if (latestDate > 0) {
                displayRange = this.rangeEndingAt(quickCode, latestDate);
                records = this.filterByRange(allPoints, displayRange);
                fallbackToLatest = records.length > 0;
            }
        }

        this.ensureHistoryBucket(device, requestedKey);
        device.data['history'][requestedKey][quickCode] = records;
        this.setLocalHistoryStatus(device, requestedKey, quickCode, {
            latestPullFailed,
            requestSucceeded,
            fallbackToLatest,
            requestedRange: range,
            displayRange,
            updatedAt: Date.now()
        });
        this.setMemoryMeta(device, requestedKey, quickCode, Date.now());
        await this.writeHistoryCache(
            device,
            requestedKey,
            quickCode,
            records,
            cache.schema || device.data['tlvSchema'] || null
        );
        device.subject?.next({
            key: 'localHistoryReady',
            dataKey: requestedKey,
            resolvedKey,
            quickCode
        });
        return requestSucceeded || records.length > 0;
    }

    private hydrateCachedRawTimeSeries(
        device,
        requestedKey: string,
        resolvedKey: string,
        quickCode: string,
        cache: LocalRawHistoryCache,
        sources: Array<'local' | 'cloud'>,
        requestedRange: LocalHistoryCoverage
    ) {
        const sourceSet = new Set(sources);
        const sourceRecords = cache.records.filter(record =>
            sourceSet.has(this.readHistoryRecordSource(record))
        );
        const decodedRecords = this.deviceProtocolService.decodeHistoryRecords(
            sourceRecords,
            cache.schema || device.data?.['tlvSchema'] || null,
            resolvedKey
        );
        const allPoints = this.mergeHistoryPoints(
            decodedRecords,
            cache.live[resolvedKey] || []
        );
        let displayRange = requestedRange;
        let records = this.filterByRange(allPoints, displayRange);
        if (records.length === 0 && allPoints.length > 0) {
            const latestDate = this.latestPointDate(allPoints);
            if (latestDate > 0) {
                displayRange = this.rangeEndingAt(quickCode, latestDate);
                records = this.filterByRange(allPoints, displayRange);
            }
        }
        if (records.length === 0) return;

        this.ensureHistoryBucket(device, requestedKey);
        device.data['history'][requestedKey][quickCode] = records;
        this.setMemoryMeta(device, requestedKey, quickCode, cache.updatedAt || Date.now());
        device.subject?.next({
            key: 'localHistoryReady',
            dataKey: requestedKey,
            resolvedKey,
            quickCode,
            cached: true
        });
    }

    async ensureChartLocalStorage(device, dataKeys: string[]): Promise<boolean> {
        return this.deviceService.ensureChartLocalStorage(device, dataKeys);
    }

    async ingestLivePoint(device, dataKey: string): Promise<boolean> {
        if (!device || !dataKey) return false;
        const resolvedKey = this.deviceProtocolService.resolveHistoryFieldName(device, dataKey);
        const livePoint = this.readLivePoint(device, resolvedKey);
        if (!livePoint) return false;

        const cache = await this.readLocalRawHistoryCache(device);
        cache.live[resolvedKey] = this.mergeHistoryPoints(
            cache.live[resolvedKey] || [],
            [livePoint]
        ).slice(-5000);
        cache.coverage = this.extendRecentCoverage(cache.coverage, livePoint.date);
        cache.updatedAt = Date.now();
        this.scheduleLocalRawHistoryCacheWrite(device, cache);

        ['1h', '1d', '1w', '1m'].forEach(code => {
            const bucket = device?.data?.history?.[dataKey]?.[code];
            if (!Array.isArray(bucket)) return;
            const merged = this.mergeHistoryPoints(bucket, [livePoint]);
            const latestDate = this.latestPointDate(merged);
            const range = latestDate > 0
                ? this.rangeEndingAt(code, latestDate)
                : this.quickCodeRange(code);
            device.data.history[dataKey][code] = this.filterByRange(
                merged,
                range
            );
            this.setLocalHistoryStatus(device, dataKey, code, {
                ...(this.getLocalHistoryStatus(device, dataKey, code) || {}),
                latestPullFailed: false,
                fallbackToLatest: false,
                displayRange: range,
                updatedAt: Date.now()
            });
            this.setMemoryMeta(device, dataKey, code, Date.now());
        });
        return true;
    }

    async mergePulledLocalHistory(device): Promise<void> {
        if (!device) return;
        const cache = await this.readLocalRawHistoryCache(device);
        cache.records = this.mergeRawHistoryRecords(
            cache.records,
            this.deviceProtocolService.getLocalTlvHistoryRecords(device)
        );
        cache.schema = device.data?.tlvSchema || cache.schema || null;
        cache.updatedAt = Date.now();
        await this.writeLocalRawHistoryCache(device, cache);
    }

    private ensureHistoryBucket(device, datakey) {
        if (!device.data) device.data = {};
        if (typeof device.data['history'] == 'undefined')
            device.data['history'] = {}
        if (typeof device.data['history'][datakey] == 'undefined')
            device.data['history'][datakey] = {}
        if (typeof device.data['historyMeta'] == 'undefined')
            device.data['historyMeta'] = {}
        if (typeof device.data['historyMeta'][datakey] == 'undefined')
            device.data['historyMeta'][datakey] = {}
        if (typeof device.data['historyStatus'] == 'undefined')
            device.data['historyStatus'] = {}
        if (typeof device.data['historyStatus'][datakey] == 'undefined')
            device.data['historyStatus'][datakey] = {}
    }

    getLocalHistoryStatus(device, datakey, quickCode) {
        return device?.data?.['historyStatus']?.[datakey]?.[quickCode] || null;
    }

    private setLocalHistoryStatus(device, datakey, quickCode, status) {
        this.ensureHistoryBucket(device, datakey);
        device.data['historyStatus'][datakey][quickCode] = status;
    }

    private getMemoryMeta(device, datakey, quickCode) {
        return device?.data?.['historyMeta']?.[datakey]?.[quickCode];
    }

    private setMemoryMeta(device, datakey, quickCode, updatedAt) {
        this.ensureHistoryBucket(device, datakey);
        device.data['historyMeta'][datakey][quickCode] = { updatedAt };
    }

    private async readHistoryCache(device, datakey, quickCode) {
        const cacheKey = this.getHistoryCacheKey(device, datakey, quickCode);
        try {
            const cached = await this.storage.get(cacheKey);
            if (!cached || cached.version !== 1 || !Array.isArray(cached.records)) return null;
            const currentSchema = device?.data?.tlvSchema || null;
            if (
                currentSchema
                && (
                    !cached.schema
                    || this.schemasConflict(currentSchema, cached.schema)
                )
            ) {
                if (typeof (this.storage as any).remove === 'function') {
                    await (this.storage as any).remove(cacheKey);
                }
                return null;
            }
            return {
                records: cached.records,
                updatedAt: Number(cached.updatedAt || 0),
                schema: cached.schema || null
            };
        } catch (error) {
            return null;
        }
    }

    private async writeHistoryCache(device, datakey, quickCode, records, schema) {
        try {
            await this.storage.set(this.getHistoryCacheKey(device, datakey, quickCode), {
                version: 1,
                deviceName: device?.deviceName,
                datakey,
                quickCode,
                updatedAt: Date.now(),
                schema,
                records: Array.isArray(records) ? records : []
            });
        } catch (error) {
            console.warn('history cache write failed', error);
        }
    }

    private getHistoryCacheKey(device, datakey, quickCode) {
        return `device-history-cache:${device?.deviceName || device?.id || ''}:${datakey}:${quickCode || 'default'}`;
    }

    private isFresh(updatedAt) {
        return Number(updatedAt || 0) > 0 && (Date.now() - Number(updatedAt)) < this.intervalTime;
    }

    private getStorageTarget(device, datakey): 'local' | 'cloud' | 'both' | null {
        const config = this.deviceProtocolService.getDataSchemaConfig(device);
        const fields = config?.fields || {};
        const policy = fields[datakey] || fields[`${datakey}.val`] || fields[`${datakey}.$value`];
        if (!policy || policy.mode !== 'storage') return null;
        const target = String(policy.storageTarget || 'local').toLowerCase();
        if (target === 'both' || target === 'local+cloud') return 'both';
        if (target === 'cloud' || target === 'server') return 'cloud';
        return 'local';
    }

    private quickCodeRange(quickCode): LocalHistoryCoverage {
        const nowSec = Math.floor(Date.now() / 1000);
        return this.rangeEndingAt(quickCode, nowSec);
    }

    private quickCodeWindowSec(quickCode): number {
        return quickCode === '1d'
            ? 86400
            : quickCode === '1w'
                ? 86400 * 7
                : quickCode === '1m'
                    ? 86400 * 31
                    : 3600;
    }

    private rangeEndingAt(quickCode, toSec: number): LocalHistoryCoverage {
        const normalizedTo = Math.max(1, Math.round(Number(toSec) || 0));
        const windowSec = this.quickCodeWindowSec(quickCode);
        return {
            fromSec: Math.max(1, normalizedTo - windowSec),
            toSec: normalizedTo
        };
    }

    private latestPointDate(records: LocalHistoryPoint[]): number {
        return (records || []).reduce((latest, item) => {
            const date = Math.round(Number(item?.date) || 0);
            return date > latest ? date : latest;
        }, 0);
    }

    private localHistoryLimitForRange(fromSec: number, toSec: number) {
        const durationSec = Math.max(1, toSec - fromSec + 1);
        // Storage cannot be configured faster than once per minute.
        return Math.max(16, Math.min(50000, Math.ceil(durationSec / 60) + 16));
    }

    private filterByRange(records: LocalHistoryPoint[], range: LocalHistoryCoverage) {
        if (!Array.isArray(records)) return [];
        return records.filter(item => {
            const date = Number(item?.date);
            return Number.isFinite(date)
                && date >= range.fromSec
                && date <= range.toSec;
        });
    }

    private getMissingCoverage(
        coverage: LocalHistoryCoverage[],
        requested: LocalHistoryCoverage
    ): LocalHistoryCoverage[] {
        const normalized = this.mergeCoverage(coverage || []);
        const missing: LocalHistoryCoverage[] = [];
        let cursor = requested.fromSec;

        normalized.forEach(item => {
            if (item.toSec < cursor || item.fromSec > requested.toSec) return;
            if (item.fromSec > cursor) {
                missing.push({
                    fromSec: cursor,
                    toSec: Math.min(requested.toSec, item.fromSec - 1)
                });
            }
            cursor = Math.max(cursor, item.toSec + 1);
        });

        if (cursor <= requested.toSec) {
            missing.push({ fromSec: cursor, toSec: requested.toSec });
        }
        return missing.filter(item => item.fromSec <= item.toSec);
    }

    private pullMissingRawRange(
        device,
        cache: LocalRawHistoryCache,
        range: LocalHistoryCoverage,
        resolvedKey: string,
        source: 'local' | 'cloud'
    ): Promise<boolean> {
        this.ensureSourceCoverage(cache);
        const deviceName = String(device?.deviceName || device?.id || '');
        const pullKey = `${deviceName}:${source}:${range.fromSec}:${range.toSec}`;
        if (this.localRangePullPromises[pullKey]) {
            return this.localRangePullPromises[pullKey];
        }

        const promise = (async () => {
            const limit = this.localHistoryLimitForRange(range.fromSec, range.toSec);
            const success = source === 'local'
                ? await this.deviceService.requestLocalTlvHistory(device, limit, {
                    fromSec: range.fromSec,
                    toSec: range.toSec,
                    dataKey: resolvedKey
                })
                : await this.deviceService.requestCloudTlvHistory(device, limit, {
                    fromSec: range.fromSec,
                    toSec: range.toSec,
                    dataKey: resolvedKey
                });
            if (!success) {
                return false;
            }

            const incoming = (source === 'local'
                ? this.deviceProtocolService.getLocalTlvHistoryRecords(device)
                : this.deviceProtocolService.getCloudTlvHistoryRecords(device))
                .map(record => ({ ...record, source }));
            cache.records = this.mergeRawHistoryRecords(cache.records, incoming);
            cache.sourceCoverage[source] = this.mergeCoverage(
                cache.sourceCoverage[source],
                range
            );
            cache.coverage = this.mergeCoverage(cache.coverage, range);
            return true;
        })().finally(() => {
            delete this.localRangePullPromises[pullKey];
        });
        this.localRangePullPromises[pullKey] = promise;
        return promise;
    }

    private mergeCoverage(
        coverage: LocalHistoryCoverage[],
        added?: LocalHistoryCoverage
    ): LocalHistoryCoverage[] {
        const items = [...(coverage || []), ...(added ? [added] : [])]
            .map(item => ({
                fromSec: Math.max(0, Math.round(Number(item?.fromSec) || 0)),
                toSec: Math.max(0, Math.round(Number(item?.toSec) || 0))
            }))
            .filter(item => item.fromSec > 0 && item.toSec >= item.fromSec)
            .sort((left, right) => left.fromSec - right.fromSec);
        const merged: LocalHistoryCoverage[] = [];

        items.forEach(item => {
            const last = merged[merged.length - 1];
            if (!last || item.fromSec > last.toSec + 1) {
                merged.push({ ...item });
                return;
            }
            last.toSec = Math.max(last.toSec, item.toSec);
        });
        return merged;
    }

    private extendRecentCoverage(
        coverage: LocalHistoryCoverage[],
        liveDateSec: number
    ): LocalHistoryCoverage[] {
        const normalized = this.mergeCoverage(coverage || []);
        const date = Math.round(Number(liveDateSec));
        if (!Number.isFinite(date) || date <= 0) return normalized;
        if (normalized.length === 0) {
            return [{ fromSec: date, toSec: date }];
        }

        const last = normalized[normalized.length - 1];
        if (date <= last.toSec) return normalized;
        // Normal MQTT data is the live tail of the same timeline. Extend only a
        // short recent gap so an offline device never fabricates long coverage.
        if (date - last.toSec <= 300) {
            last.toSec = date;
            return normalized;
        }
        return this.mergeCoverage(normalized, { fromSec: date, toSec: date });
    }

    private mergeRawHistoryRecords(current: any[], incoming: any[]) {
        const merged = new Map<string, any>();
        [...(current || []), ...(incoming || [])].forEach(record => {
            const hex = String(record?.payloadHex ?? record?.hex ?? '');
            const timestamp = this.readRecordTimestampSec(record);
            const schemaId = Number(record?.schemaId ?? record?.sid ?? 0);
            const source = this.readHistoryRecordSource(record);
            if (!hex || timestamp <= 0) return;
            merged.set(`${source}:${timestamp}:${schemaId}:${hex}`, {
                ...record,
                source,
                tsSec: timestamp,
                payloadHex: hex
            });
        });
        return Array.from(merged.values())
            .sort((left, right) => this.readRecordTimestampSec(left) - this.readRecordTimestampSec(right))
            .slice(-50000);
    }

    private mergeHistoryPoints(current: LocalHistoryPoint[], incoming: LocalHistoryPoint[]) {
        const merged = new Map<number, LocalHistoryPoint>();
        [...(current || []), ...(incoming || [])].forEach(point => {
            const date = Math.round(Number(point?.date));
            const value = Number(point?.value);
            if (!Number.isFinite(date) || date <= 0 || !Number.isFinite(value)) return;
            merged.set(date, { date, value });
        });
        return Array.from(merged.values()).sort((left, right) => left.date - right.date);
    }

    private readRecordTimestampSec(record: any) {
        const seconds = Number(record?.tsSec ?? record?.timestampSec);
        if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds);
        const timestamp = Number(record?.timestamp ?? record?.date ?? record?.ts);
        if (!Number.isFinite(timestamp) || timestamp <= 0) return 0;
        return Math.round(timestamp > 10000000000 ? timestamp / 1000 : timestamp);
    }

    private readLivePoint(device, resolvedKey: string): LocalHistoryPoint | null {
        const separator = resolvedKey.indexOf('.');
        const widgetKey = separator > 0 ? resolvedKey.slice(0, separator) : resolvedKey;
        const propKey = separator > 0 ? resolvedKey.slice(separator + 1) : '';
        const widgetValue = device?.data?.[widgetKey];
        const rawValue = propKey && propKey !== '$value'
            ? widgetValue?.[propKey]
            : widgetValue;
        const scalarValue = rawValue && typeof rawValue === 'object'
            ? (rawValue.val ?? rawValue.value ?? rawValue.raw)
            : rawValue;
        const numericValue = Number(scalarValue);
        if (!Number.isFinite(numericValue)) return null;

        const rawDate = Number(widgetValue?.date ?? device?.data?.date ?? Date.now() / 1000);
        const date = Math.round(rawDate > 10000000000 ? rawDate / 1000 : rawDate);
        if (!Number.isFinite(date) || date <= 0) return null;
        return { date, value: numericValue };
    }

    private async readLocalRawHistoryCache(device): Promise<LocalRawHistoryCache> {
        const deviceName = String(device?.deviceName || device?.id || '');
        if (this.localRawCacheMemory[deviceName]) {
            this.ensureSourceCoverage(this.localRawCacheMemory[deviceName]);
            const memoryCache = this.reconcileLocalRawHistorySchema(
                device,
                this.localRawCacheMemory[deviceName]
            );
            if (memoryCache !== this.localRawCacheMemory[deviceName]) {
                await this.writeLocalRawHistoryCache(device, memoryCache);
            }
            return memoryCache;
        }
        if (this.localRawCacheLoadPromises[deviceName]) {
            return this.localRawCacheLoadPromises[deviceName];
        }

        const loadPromise = (async () => {
            let cached: any = null;
            try {
                cached = await this.storage.get(this.getLocalRawHistoryCacheKey(device));
            } catch (error) {
                cached = null;
            }
            const cacheNeedsUpgrade = !!cached
                && Number(cached.version || 0) !== LOCAL_RAW_HISTORY_CACHE_VERSION;
            const sourceCache = cacheNeedsUpgrade ? null : cached;
            if (cacheNeedsUpgrade) {
                this.clearRuntimeHistory(device, 'cache-upgrade');
            }

            let normalized: LocalRawHistoryCache = {
                version: LOCAL_RAW_HISTORY_CACHE_VERSION,
                deviceName,
                updatedAt: Number(sourceCache?.updatedAt || 0),
                schema: sourceCache?.schema || device?.data?.tlvSchema || null,
                coverage: this.mergeCoverage(Array.isArray(sourceCache?.coverage) ? sourceCache.coverage : []),
                sourceCoverage: {
                    local: this.mergeCoverage(
                        Array.isArray(sourceCache?.sourceCoverage?.local)
                            ? sourceCache.sourceCoverage.local
                            : []
                    ),
                    cloud: this.mergeCoverage(
                        Array.isArray(sourceCache?.sourceCoverage?.cloud)
                            ? sourceCache.sourceCoverage.cloud
                            : []
                    )
                },
                records: this.mergeRawHistoryRecords([], Array.isArray(sourceCache?.records) ? sourceCache.records : []),
                live: sourceCache?.live && typeof sourceCache.live === 'object' ? sourceCache.live : {}
            };
            const normalizedBeforeReconcile = normalized;
            normalized = this.reconcileLocalRawHistorySchema(device, normalized);
            this.localRawCacheMemory[deviceName] = normalized;
            if (cached && (cacheNeedsUpgrade || normalized !== normalizedBeforeReconcile)) {
                await this.storage.set(this.getLocalRawHistoryCacheKey(device), normalized);
            }
            return normalized;
        })();
        this.localRawCacheLoadPromises[deviceName] = loadPromise;
        try {
            return await loadPromise;
        } finally {
            delete this.localRawCacheLoadPromises[deviceName];
        }
    }

    private ensureSourceCoverage(cache: LocalRawHistoryCache): void {
        if (!cache.sourceCoverage || typeof cache.sourceCoverage !== 'object') {
            cache.sourceCoverage = { local: [], cloud: [] };
            return;
        }
        cache.sourceCoverage.local = this.mergeCoverage(
            Array.isArray(cache.sourceCoverage.local) ? cache.sourceCoverage.local : []
        );
        cache.sourceCoverage.cloud = this.mergeCoverage(
            Array.isArray(cache.sourceCoverage.cloud) ? cache.sourceCoverage.cloud : []
        );
    }

    private async writeLocalRawHistoryCache(device, cache: LocalRawHistoryCache) {
        const deviceName = String(device?.deviceName || device?.id || '');
        cache.updatedAt = Date.now();
        this.localRawCacheMemory[deviceName] = cache;
        try {
            await this.storage.set(this.getLocalRawHistoryCacheKey(device), cache);
        } catch (error) {
            console.warn('local raw history cache write failed', error);
        }
    }

    private scheduleLocalRawHistoryCacheWrite(device, cache: LocalRawHistoryCache) {
        const deviceName = String(device?.deviceName || device?.id || '');
        this.localRawCacheMemory[deviceName] = cache;
        clearTimeout(this.localRawCacheWriteTimers[deviceName]);
        this.localRawCacheWriteTimers[deviceName] = setTimeout(() => {
            delete this.localRawCacheWriteTimers[deviceName];
            this.writeLocalRawHistoryCache(device, cache).catch(() => undefined);
        }, 500);
    }

    private getLocalRawHistoryCacheKey(device) {
        return `device-local-tlv-history-cache:${device?.deviceName || device?.id || ''}`;
    }

    private reconcileLocalRawHistorySchema(
        device,
        cache: LocalRawHistoryCache
    ): LocalRawHistoryCache {
        const currentSchema = device?.data?.tlvSchema || null;
        const currentSchemaId = this.readSchemaId(currentSchema);
        const cachedSchemaId = this.readSchemaId(cache?.schema);
        const schemaChanged = currentSchemaId > 0
            && cachedSchemaId > 0
            && this.schemasConflict(currentSchema, cache?.schema);

        if (!schemaChanged) {
            if (!cache.schema && currentSchema) {
                cache.schema = currentSchema;
            }
            return cache;
        }

        this.clearRuntimeHistory(device, 'schema-reset');

        return {
            version: LOCAL_RAW_HISTORY_CACHE_VERSION,
            deviceName: String(device?.deviceName || device?.id || ''),
            updatedAt: Date.now(),
            schema: currentSchema,
            coverage: [],
            sourceCoverage: {
                local: [],
                cloud: []
            },
            records: [],
            live: {}
        };
    }

    private readHistoryRecordSource(record: any): 'local' | 'cloud' {
        return record?.source === 'cloud' ? 'cloud' : 'local';
    }

    private clearRuntimeHistory(device: any, status: string): void {
        if (!device?.data) return;
        device.data.history = {};
        device.data.historyMeta = {};
        device.data.historyStatus = {};
        ['localTlvHistory', 'cloudTlvHistory'].forEach(historyKey => {
            const history = device.data[historyKey];
            if (!history || typeof history !== 'object') return;
            history.records = [];
            history.count = 0;
            history.received = 0;
            history.status = status;
        });
    }

    private readSchemaId(schema: any): number {
        const schemaId = Number(schema?.schemaId ?? schema?.sid ?? schema?.c?.sid ?? 0);
        return Number.isInteger(schemaId) && schemaId > 0 ? schemaId : 0;
    }

    private readSchemaFingerprint(schema: any): string {
        const properties = schema?.properties ?? schema?.fields ?? schema?.f;
        if (!Array.isArray(properties) || properties.length === 0) return '';
        return JSON.stringify(properties.map((property: any) => {
            if (Array.isArray(property)) return property;
            return [
                property?.id ?? 0,
                property?.name ?? '',
                property?.type ?? '',
                property?.widgetKey ?? property?.k ?? '',
                property?.propKey ?? property?.p ?? '',
                property?.widgetType ?? property?.w ?? '',
                property?.arrayIndex ?? property?.i ?? '',
                property?.unit ?? property?.u ?? ''
            ];
        }));
    }

    private schemasConflict(left: any, right: any): boolean {
        if (!left || !right) return false;
        const leftId = this.readSchemaId(left);
        const rightId = this.readSchemaId(right);
        if (leftId > 0 && rightId > 0 && leftId !== rightId) {
            return true;
        }

        const leftFingerprint = this.readSchemaFingerprint(left);
        const rightFingerprint = this.readSchemaFingerprint(right);
        return !!leftFingerprint
            && !!rightFingerprint
            && leftFingerprint !== rightFingerprint;
    }

    private requestPersistentStorage() {
        const nav: any = typeof navigator !== 'undefined' ? navigator : null;
        if (!nav?.storage?.persist) return;
        nav.storage.persist().catch(() => undefined);
    }

}
