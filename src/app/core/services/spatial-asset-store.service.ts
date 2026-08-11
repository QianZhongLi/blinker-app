import { Injectable } from '@angular/core';

export interface StoredSpatialGlb {
  id: string;
  name: string;
  buffer: ArrayBuffer;
  scale?: number;
  updatedAt: number;
}

export interface StoredSpatialImage {
  id: string;
  name: string;
  dataUrl: string;
  isFull: boolean;
  updatedAt: number;
}

@Injectable({ providedIn: 'root' })
export class SpatialAssetStoreService {
  readonly maxGlbBytes = 15 * 1024 * 1024;

  async importGlb(storageId: string, file: File): Promise<StoredSpatialGlb> {
    if (!/\.glb$/i.test(file?.name || '')) {
      throw new Error('请选择 .glb 模型文件');
    }
    if (file.size > this.maxGlbBytes) {
      throw new Error('GLB 模型不能超过 15MB');
    }
    const buffer = await file.arrayBuffer();
    this.validateGlbBuffer(buffer);
    const stored: StoredSpatialGlb = {
      id: storageId,
      name: file.name,
      buffer,
      scale: 1,
      updatedAt: Date.now()
    };
    await this.writeGlb(stored);
    return stored;
  }

  async readGlb(storageId: string): Promise<StoredSpatialGlb | null> {
    const database = await this.openDatabase();
    const result = await new Promise<StoredSpatialGlb | null>((resolve, reject) => {
      const request = database.transaction('plans', 'readonly').objectStore('plans').get(storageId);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return result;
  }

  async writeImage(stored: StoredSpatialImage): Promise<void> {
    if (!stored?.id || typeof stored.dataUrl !== 'string') {
      throw new Error('Invalid spatial image');
    }
    const database = await this.openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('plans', 'readwrite');
      transaction.objectStore('plans').put({
        id: stored.id,
        name: String(stored.name || ''),
        dataUrl: stored.dataUrl,
        isFull: stored.isFull !== false,
        updatedAt: Number(stored.updatedAt) || Date.now()
      });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  }

  async readImage(storageId: string): Promise<StoredSpatialImage | null> {
    const database = await this.openDatabase();
    const result = await new Promise<StoredSpatialImage | null>((resolve, reject) => {
      const request = database.transaction('plans', 'readonly').objectStore('plans').get(storageId);
      request.onsuccess = () => {
        const value = request.result;
        resolve(value && typeof value.dataUrl === 'string' ? value : null);
      };
      request.onerror = () => reject(request.error);
    });
    database.close();
    return result;
  }

  private async writeGlb(stored: StoredSpatialGlb) {
    const database = await this.openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('plans', 'readwrite');
      transaction.objectStore('plans').put(stored);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  }

  private openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('当前浏览器不支持本地模型存储'));
        return;
      }
      const request = indexedDB.open('blinker-floorplan', 1);
      request.onerror = () => reject(request.error);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('plans')) {
          database.createObjectStore('plans', { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
    });
  }

  private validateGlbBuffer(buffer: ArrayBuffer) {
    if (!buffer || buffer.byteLength < 20) {
      throw new Error('GLB 文件内容为空或不完整');
    }
    const view = new DataView(buffer);
    const magic = view.getUint32(0, true);
    const version = view.getUint32(4, true);
    const declaredLength = view.getUint32(8, true);
    const jsonLength = view.getUint32(12, true);
    const jsonType = view.getUint32(16, true);
    if (magic !== 0x46546c67 || version !== 2 || declaredLength !== buffer.byteLength) {
      throw new Error('仅支持标准 GLB 2.0 模型');
    }
    if (jsonType !== 0x4e4f534a || jsonLength <= 0 || 20 + jsonLength > buffer.byteLength) {
      throw new Error('GLB 模型缺少有效的 JSON 场景');
    }
    let document: any;
    try {
      const bytes = new Uint8Array(buffer, 20, jsonLength);
      document = JSON.parse(new TextDecoder('utf-8').decode(bytes).trim());
    } catch (_error) {
      throw new Error('GLB 场景描述无法解析');
    }
    const uris = ([] as string[])
      .concat((document.buffers || []).map((item: any) => item?.uri).filter(Boolean))
      .concat((document.images || []).map((item: any) => item?.uri).filter(Boolean));
    if (uris.some(uri => !/^data:/i.test(String(uri)))) {
      throw new Error('GLB 必须包含全部模型与纹理，不能引用网络文件');
    }
  }
}
