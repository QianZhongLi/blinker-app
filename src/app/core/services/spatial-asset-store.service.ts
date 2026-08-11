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
  color?: string;
  updatedAt: number;
}

@Injectable({ providedIn: 'root' })
export class SpatialAssetStoreService {
  readonly maxGlbBytes = 15 * 1024 * 1024;

  prepareImageFile(file: File): Promise<string> {
    if (!/^image\/(png|jpeg|webp)$/i.test(file?.type || '')) {
      return Promise.reject(new Error('请选择 PNG、JPEG 或 WebP 图片'));
    }
    if (file.size > 20 * 1024 * 1024) {
      return Promise.reject(new Error('图片不能超过 20MB'));
    }

    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('无法读取本地图片'));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error('图片格式无法识别'));
        image.onload = () => {
          const maxSide = 1600;
          const maxDataUrlChars = 900 * 1024;
          const ratio = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
          let width = Math.max(1, Math.round(image.naturalWidth * ratio));
          let height = Math.max(1, Math.round(image.naturalHeight * ratio));
          let quality = 0.82;
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d');
          if (!context) {
            reject(new Error('当前设备无法处理图片'));
            return;
          }

          for (let attempt = 0; attempt < 6; attempt++) {
            canvas.width = width;
            canvas.height = height;
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, width, height);
            context.drawImage(image, 0, 0, width, height);
            const dataUrl = canvas.toDataURL('image/jpeg', quality);
            if (dataUrl.length <= maxDataUrlChars) {
              resolve(dataUrl);
              return;
            }
            width = Math.max(1, Math.round(width * 0.82));
            height = Math.max(1, Math.round(height * 0.82));
            quality = Math.max(0.58, quality - 0.05);
          }

          reject(new Error('图片内容过大，请裁剪后再试'));
        };
        image.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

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
        color: String(stored.color || ''),
        updatedAt: Number(stored.updatedAt) || Date.now()
      });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  }

  async writeRecord<T extends { id: string }>(stored: T): Promise<void> {
    if (!stored?.id) throw new Error('Invalid spatial record');
    const database = await this.openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('plans', 'readwrite');
      transaction.objectStore('plans').put(stored);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  }

  async readRecord<T>(storageId: string): Promise<T | null> {
    const database = await this.openDatabase();
    const result = await new Promise<T | null>((resolve, reject) => {
      const request = database.transaction('plans', 'readonly').objectStore('plans').get(storageId);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return result;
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
