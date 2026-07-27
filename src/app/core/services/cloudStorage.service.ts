import { Injectable } from '@angular/core';
import { DataService } from './data.service';
import { HttpClient } from '@angular/common/http';
import { BlinkerResponse } from '../model/response.model';
import { API } from 'src/app/configs/api.config';
import { DeviceProtocolService } from './device-protocol.service';
import { Storage } from '@ionic/storage';

@Injectable({
    providedIn: 'root'
})
export class CloudStorageService {

    get uuid() {
        return this.dataService.auth.uuid
    }

    get token() {
        return this.dataService.auth.token
    }

    constructor(
        private http: HttpClient,
        private dataService: DataService,
        private deviceProtocolService: DeviceProtocolService,
        private storage: Storage
    ) {
        this.requestPersistentStorage();
    }

    intervalTime = 300000;

    async getTimeSeriesData(device, datakey, quickCode = ''): Promise<boolean> {
        this.ensureHistoryBucket(device, datakey);

        const memoryRecords = device.data['history'][datakey][quickCode];
        const memoryMeta = this.getMemoryMeta(device, datakey, quickCode);
        if (Array.isArray(memoryRecords) && this.isFresh(memoryMeta?.updatedAt)) {
            return true;
        }

        const cached = await this.readHistoryCache(device, datakey, quickCode);
        if (cached) {
            device.data['history'][datakey][quickCode] = cached.records;
            this.setMemoryMeta(device, datakey, quickCode, cached.updatedAt);
            if (cached.schema) {
                device.data['tlvSchema'] = cached.schema;
            }

            if (this.isFresh(cached.updatedAt)) {
                return true;
            }

            if (cached.records.length > 0) {
                this.refreshTimeSeriesData(device, datakey, quickCode).catch(error => this.handleError(error));
                return true;
            }
        }

        return this.refreshTimeSeriesData(device, datakey, quickCode);
    }

    private refreshTimeSeriesData(device, datakey, quickCode = ''): Promise<boolean> {
        return this.http.get<BlinkerResponse>(API.DEVICE.TIME_SERIES_DATA, {
            params: {
                uuid: this.uuid,
                token: this.token,
                deviceName: device.deviceName,
                dataType: datakey,
                quickCode: quickCode
            }
        })
            .toPromise()
            .then(async response => {
                let data = JSON.parse(JSON.stringify(response));
                if (data.message == 1000) {
                    let records = [];
                    let schema = null;
                    if (data.detail && data.detail.protocol === 'tlv') {
                        if (data.detail.schema) {
                            device.data['tlvSchema'] = data.detail.schema;
                            schema = data.detail.schema;
                        }
                        records = this.deviceProtocolService.decodeHistoryRecords(
                            data.detail.records || [],
                            data.detail.schema || device.data['tlvSchema'] || null,
                            datakey
                        );
                    } else {
                        records = Array.isArray(data.detail) ? data.detail : [];
                    }

                    this.ensureHistoryBucket(device, datakey);
                    device.data['history'][datakey][quickCode] = records;
                    this.setMemoryMeta(device, datakey, quickCode, Date.now());
                    await this.writeHistoryCache(device, datakey, quickCode, records, schema || device.data['tlvSchema'] || null);
                    return true
                }
                return false;
            })
            .catch(error => this.handleError(error));
    }

    getNewTsData(device, datakey, quickCode) {
        this.http.get('', {
            params: {
                uuid: this.uuid,
                token: this.token,
                device: device.deviceName,
                code: quickCode,
                keyword: [datakey]
            }
        })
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
    }

    private getMemoryMeta(device, datakey, quickCode) {
        return device?.data?.['historyMeta']?.[datakey]?.[quickCode];
    }

    private setMemoryMeta(device, datakey, quickCode, updatedAt) {
        this.ensureHistoryBucket(device, datakey);
        device.data['historyMeta'][datakey][quickCode] = { updatedAt };
    }

    private async readHistoryCache(device, datakey, quickCode) {
        try {
            const cached = await this.storage.get(this.getHistoryCacheKey(device, datakey, quickCode));
            if (!cached || cached.version !== 1 || !Array.isArray(cached.records)) return null;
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

    private requestPersistentStorage() {
        const nav: any = typeof navigator !== 'undefined' ? navigator : null;
        if (!nav?.storage?.persist) return;
        nav.storage.persist().catch(() => undefined);
    }

    handleError(error: any): boolean {
        console.error('An error occurred', error);
        return false;
    }

}
