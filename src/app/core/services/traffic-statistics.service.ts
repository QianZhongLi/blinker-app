import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

export type TrafficDirection = 'tx' | 'rx';

export interface TrafficCounter {
  messages: number;
  payloadBytes: number;
  mqttBytes: number;
  wireEstimateBytes: number;
  restoredJsonBytes: number;
  equivalentJsonBytes: number;
  equivalentMqttBytes: number;
}

export interface TrafficCategoryCounter extends TrafficCounter {
  category: string;
}

export interface HttpTrafficCounter {
  requests: number;
  failures: number;
  requestBodyBytes: number;
  responseBodyBytes: number;
  httpBytes: number;
  wireEstimateBytes: number;
  browserTransferBytes: number;
  elapsedMs: number;
}

export interface TrafficStatisticsSnapshot {
  startedAt: number;
  updatedAt: number;
  mqtt: {
    connectionState: 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'closed' | 'error';
    clientId: string | null;
    connectedAt: number | null;
    lastDisconnectedAt: number | null;
    reconnects: number;
    errors: number;
    tx: TrafficCounter;
    rx: TrafficCounter;
    controlTxBytes: number;
    controlRxBytes: number;
    controlTxPackets: number;
    controlRxPackets: number;
    categories: TrafficCategoryCounter[];
  };
  http: HttpTrafficCounter;
  comparison: {
    actualMqttBytes: number;
    equivalentJsonMqttBytes: number;
    restoredJsonBytes: number;
    ratioPercent: number | null;
    savedPercent: number | null;
  };
}

export interface MqttPublishTrafficInput {
  direction: TrafficDirection;
  topic: string;
  payload: any;
  protocol: 'tlv' | 'json' | 'unknown';
  restoredJson?: any;
  equivalentJson?: any;
  category?: string;
  deviceName?: string | null;
  secure?: boolean;
  packet?: any;
}

export interface HttpTrafficToken {
  startedAt: number;
  performanceStartedAt: number;
  method: string;
  url: string;
  requestBodyBytes: number;
  requestEstimateBytes: number;
}

@Injectable({
  providedIn: 'root'
})
export class TrafficStatisticsService {
  private snapshotValue = this.createSnapshot();
  private categoryCounters: { [category: string]: TrafficCategoryCounter } = {};
  private emitTimer: any;

  readonly changes = new BehaviorSubject<TrafficStatisticsSnapshot>(this.cloneSnapshot());

  get snapshot(): TrafficStatisticsSnapshot {
    return this.cloneSnapshot();
  }

  reset(): void {
    const connection = {
      connectionState: this.snapshotValue.mqtt.connectionState,
      clientId: this.snapshotValue.mqtt.clientId,
      connectedAt: this.snapshotValue.mqtt.connectedAt,
      lastDisconnectedAt: this.snapshotValue.mqtt.lastDisconnectedAt,
      reconnects: this.snapshotValue.mqtt.reconnects,
      errors: this.snapshotValue.mqtt.errors
    };
    this.snapshotValue = this.createSnapshot();
    Object.assign(this.snapshotValue.mqtt, connection);
    this.categoryCounters = {};
    this.emitNow();
  }

  setMqttConnectionState(
    state: TrafficStatisticsSnapshot['mqtt']['connectionState'],
    clientId?: string | null
  ): void {
    this.snapshotValue.mqtt.connectionState = state;
    if (typeof clientId !== 'undefined') this.snapshotValue.mqtt.clientId = clientId;
    if (state === 'connected') this.snapshotValue.mqtt.connectedAt = Date.now();
    if (state === 'closed' || state === 'offline' || state === 'error') {
      this.snapshotValue.mqtt.lastDisconnectedAt = Date.now();
    }
    if (state === 'reconnecting') this.snapshotValue.mqtt.reconnects++;
    if (state === 'error') this.snapshotValue.mqtt.errors++;
    this.scheduleEmit();
  }

  classifyPayload(value: any, protocol: string = 'unknown', control = false): string {
    const parsed = this.parseJson(value);
    const root = parsed && typeof parsed === 'object' ? parsed : value;
    const nestedControl = root?.c || root?.data?.c;
    const controlType = String(nestedControl?.t || nestedControl?.type || '').toLowerCase();

    if (controlType === 'a' || controlType === 'alias') return 'alias';
    if (controlType === 's' || controlType === 'schema' || controlType === 'tlvschema') return 'schema';
    if (controlType === 'o' || controlType === 'onlinestatus') return 'online-status';
    if (controlType === 'lh' || controlType === 'ch' || controlType.includes('history')) return 'history';
    if (controlType === 'n' || controlType === 'notify') return 'notify';
    if (root?.schema || root?.tlvSchema || root?.tlv?.schema) return 'schema';
    if (root?.tlv || control) return 'config-control';
    if (root?.get === 'state' || root?.get === 'snapshot' || root?.get === 'full') return 'state-query';
    return protocol === 'tlv' ? 'data-tlv' : (protocol === 'json' ? 'data-json' : 'unknown');
  }

  recordMqttPublish(input: MqttPublishTrafficInput): void {
    const payloadBytes = this.byteLength(input.payload);
    const mqttBytes = this.readMqttPacketBytes(input.packet)
      || this.mqttPublishPacketBytes(input.topic, payloadBytes);
    const restoredJsonBytes = this.jsonByteLength(input.restoredJson);
    const equivalentJson = typeof input.equivalentJson === 'undefined'
      ? (typeof input.restoredJson === 'undefined' ? input.payload : input.restoredJson)
      : input.equivalentJson;
    const equivalentJsonBytes = this.jsonByteLength(equivalentJson);
    const equivalentMqttBytes = this.mqttPublishPacketBytes(input.topic, equivalentJsonBytes);
    const wireEstimateBytes = this.estimateSocketWireBytes(mqttBytes, input.direction, !!input.secure);
    const counter = input.direction === 'tx' ? this.snapshotValue.mqtt.tx : this.snapshotValue.mqtt.rx;

    this.bumpCounter(counter, {
      payloadBytes,
      mqttBytes,
      wireEstimateBytes,
      restoredJsonBytes,
      equivalentJsonBytes,
      equivalentMqttBytes
    });

    const category = input.category || this.classifyPayload(input.restoredJson, input.protocol);
    if (!this.categoryCounters[category]) {
      this.categoryCounters[category] = {
        category,
        ...this.emptyCounter()
      };
    }
    this.bumpCounter(this.categoryCounters[category], {
      payloadBytes,
      mqttBytes,
      wireEstimateBytes,
      restoredJsonBytes,
      equivalentJsonBytes,
      equivalentMqttBytes
    });

    this.snapshotValue.comparison.actualMqttBytes += mqttBytes;
    this.snapshotValue.comparison.equivalentJsonMqttBytes += equivalentMqttBytes;
    this.snapshotValue.comparison.restoredJsonBytes += restoredJsonBytes;
    this.recalculateComparison();
    this.scheduleEmit();
  }

  recordMqttControlPacket(direction: TrafficDirection, packet: any, secure = false): void {
    if (!packet || packet.cmd === 'publish') return;
    const bytes = this.readMqttPacketBytes(packet);
    if (bytes <= 0) return;

    if (direction === 'tx') {
      this.snapshotValue.mqtt.controlTxPackets++;
      this.snapshotValue.mqtt.controlTxBytes += bytes;
    } else {
      this.snapshotValue.mqtt.controlRxPackets++;
      this.snapshotValue.mqtt.controlRxBytes += bytes;
    }
    this.scheduleEmit();
  }

  beginHttp(method: string, url: string, body: any, headers?: any): HttpTrafficToken {
    const requestBodyBytes = this.bodyByteLength(body);
    const requestEstimateBytes = this.estimateHttpRequestBytes(method, url, requestBodyBytes, headers);
    return {
      startedAt: Date.now(),
      performanceStartedAt: typeof performance !== 'undefined' ? performance.now() : 0,
      method,
      url,
      requestBodyBytes,
      requestEstimateBytes
    };
  }

  finishHttp(
    token: HttpTrafficToken,
    status: number,
    responseBody: any,
    headers?: any
  ): void {
    const responseBodyBytes = this.bodyByteLength(responseBody);
    const measuredRequestBytes = this.readHeaderNumber(headers, 'x-blinker-request-bytes');
    const measuredResponseBytes = this.readHeaderNumber(headers, 'x-blinker-response-bytes');
    const requestBytes = measuredRequestBytes || token.requestEstimateBytes;
    const responseBytes = measuredResponseBytes
      || this.estimateHttpResponseBytes(status, responseBodyBytes, headers);
    const httpBytes = requestBytes + responseBytes;
    const browserTransferBytes = this.readLatestTransferSize(token);

    this.snapshotValue.http.requests++;
    if (status < 200 || status >= 400) this.snapshotValue.http.failures++;
    this.snapshotValue.http.requestBodyBytes += token.requestBodyBytes;
    this.snapshotValue.http.responseBodyBytes += responseBodyBytes;
    this.snapshotValue.http.httpBytes += httpBytes;
    this.snapshotValue.http.wireEstimateBytes += this.estimateHttpWireBytes(httpBytes);
    this.snapshotValue.http.browserTransferBytes += browserTransferBytes;
    this.snapshotValue.http.elapsedMs += Math.max(0, Date.now() - token.startedAt);
    this.scheduleEmit();
  }

  toPlainText(snapshot: TrafficStatisticsSnapshot = this.snapshot): string {
    const lines = [
      `统计开始\t${new Date(snapshot.startedAt).toLocaleString()}`,
      `MQTT实际协议字节\t${snapshot.comparison.actualMqttBytes}`,
      `JSON等效协议字节\t${snapshot.comparison.equivalentJsonMqttBytes}`,
      `恢复JSON正文\t${snapshot.comparison.restoredJsonBytes}`,
      `压缩后占比\t${this.formatPercent(snapshot.comparison.ratioPercent)}`,
      `节省比例\t${this.formatPercent(snapshot.comparison.savedPercent)}`,
      `MQTT上行消息\t${snapshot.mqtt.tx.messages}`,
      `MQTT下行消息\t${snapshot.mqtt.rx.messages}`,
      `APP MQTT状态\t${snapshot.mqtt.connectionState}`,
      `APP MQTT ClientId\t${snapshot.mqtt.clientId || '-'}`,
      `MQTT控制包\t${snapshot.mqtt.controlTxPackets + snapshot.mqtt.controlRxPackets}`,
      `HTTP请求\t${snapshot.http.requests}`,
      `HTTP报文字节\t${snapshot.http.httpBytes}`,
      '',
      '类别\t消息数\t实际MQTT字节\t等效JSON MQTT字节\t占比'
    ];
    snapshot.mqtt.categories.forEach(item => {
      const ratio = item.equivalentMqttBytes > 0
        ? item.mqttBytes / item.equivalentMqttBytes * 100
        : null;
      lines.push(`${item.category}\t${item.messages}\t${item.mqttBytes}\t${item.equivalentMqttBytes}\t${this.formatPercent(ratio)}`);
    });
    return lines.join('\n');
  }

  private createSnapshot(): TrafficStatisticsSnapshot {
    const now = Date.now();
    return {
      startedAt: now,
      updatedAt: now,
      mqtt: {
        connectionState: 'idle',
        clientId: null,
        connectedAt: null,
        lastDisconnectedAt: null,
        reconnects: 0,
        errors: 0,
        tx: this.emptyCounter(),
        rx: this.emptyCounter(),
        controlTxBytes: 0,
        controlRxBytes: 0,
        controlTxPackets: 0,
        controlRxPackets: 0,
        categories: []
      },
      http: {
        requests: 0,
        failures: 0,
        requestBodyBytes: 0,
        responseBodyBytes: 0,
        httpBytes: 0,
        wireEstimateBytes: 0,
        browserTransferBytes: 0,
        elapsedMs: 0
      },
      comparison: {
        actualMqttBytes: 0,
        equivalentJsonMqttBytes: 0,
        restoredJsonBytes: 0,
        ratioPercent: null,
        savedPercent: null
      }
    };
  }

  private emptyCounter(): TrafficCounter {
    return {
      messages: 0,
      payloadBytes: 0,
      mqttBytes: 0,
      wireEstimateBytes: 0,
      restoredJsonBytes: 0,
      equivalentJsonBytes: 0,
      equivalentMqttBytes: 0
    };
  }

  private bumpCounter(counter: TrafficCounter, values: Omit<TrafficCounter, 'messages'>): void {
    counter.messages++;
    counter.payloadBytes += values.payloadBytes;
    counter.mqttBytes += values.mqttBytes;
    counter.wireEstimateBytes += values.wireEstimateBytes;
    counter.restoredJsonBytes += values.restoredJsonBytes;
    counter.equivalentJsonBytes += values.equivalentJsonBytes;
    counter.equivalentMqttBytes += values.equivalentMqttBytes;
  }

  private recalculateComparison(): void {
    const actual = this.snapshotValue.comparison.actualMqttBytes;
    const equivalent = this.snapshotValue.comparison.equivalentJsonMqttBytes;
    if (equivalent <= 0) {
      this.snapshotValue.comparison.ratioPercent = null;
      this.snapshotValue.comparison.savedPercent = null;
      return;
    }
    const ratio = actual / equivalent * 100;
    this.snapshotValue.comparison.ratioPercent = ratio;
    this.snapshotValue.comparison.savedPercent = 100 - ratio;
  }

  private scheduleEmit(): void {
    this.snapshotValue.updatedAt = Date.now();
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.emitNow();
    }, 250);
  }

  private emitNow(): void {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    this.snapshotValue.updatedAt = Date.now();
    this.changes.next(this.cloneSnapshot());
  }

  private cloneSnapshot(): TrafficStatisticsSnapshot {
    return {
      ...this.snapshotValue,
      mqtt: {
        ...this.snapshotValue.mqtt,
        tx: { ...this.snapshotValue.mqtt.tx },
        rx: { ...this.snapshotValue.mqtt.rx },
        categories: Object.keys(this.categoryCounters)
          .sort()
          .map(key => ({ ...this.categoryCounters[key] }))
      },
      http: { ...this.snapshotValue.http },
      comparison: { ...this.snapshotValue.comparison }
    };
  }

  private readMqttPacketBytes(packet: any): number {
    if (!packet) return 0;
    const cmd = String(packet.cmd || '').toLowerCase();
    let remaining = 0;

    if (cmd === 'connect') {
      remaining = 10 + this.mqttStringBytes(packet.clientId || '');
      if (packet.will) {
        remaining += this.mqttStringBytes(packet.will.topic || '');
        remaining += this.mqttBinaryBytes(packet.will.payload);
      }
      if (typeof packet.username !== 'undefined') remaining += this.mqttStringBytes(packet.username);
      if (typeof packet.password !== 'undefined') remaining += this.mqttBinaryBytes(packet.password);
    } else if (cmd === 'connack') {
      remaining = 2;
    } else if (cmd === 'subscribe') {
      remaining = 2 + (packet.subscriptions || []).reduce((sum: number, item: any) => {
        return sum + this.mqttStringBytes(item?.topic || '') + 1;
      }, 0);
    } else if (cmd === 'suback') {
      remaining = 2 + (packet.granted?.length || 0);
    } else if (cmd === 'unsubscribe') {
      remaining = 2 + (packet.unsubscriptions || []).reduce((sum: number, topic: string) => {
        return sum + this.mqttStringBytes(topic || '');
      }, 0);
    } else if (cmd === 'unsuback' || cmd === 'puback' || cmd === 'pubrec'
      || cmd === 'pubrel' || cmd === 'pubcomp') {
      remaining = 2;
    } else if (cmd === 'pingreq' || cmd === 'pingresp' || cmd === 'disconnect') {
      remaining = 0;
    } else if (cmd === 'publish') {
      const qos = Number(packet.qos || 0);
      remaining = 2 + this.byteLength(packet.topic || '')
        + (qos > 0 ? 2 : 0)
        + this.byteLength(packet.payload);
    } else {
      remaining = Math.max(0, Number(packet.length || 0));
    }

    return 1 + this.variableByteLength(remaining) + remaining;
  }

  private mqttStringBytes(value: any): number {
    return 2 + this.byteLength(value == null ? '' : String(value));
  }

  private mqttBinaryBytes(value: any): number {
    return 2 + this.byteLength(value);
  }

  private mqttPublishPacketBytes(topic: string, payloadBytes: number): number {
    const remaining = 2 + this.byteLength(topic || '') + Math.max(0, payloadBytes);
    return 1 + this.variableByteLength(remaining) + remaining;
  }

  private variableByteLength(value: number): number {
    if (value < 128) return 1;
    if (value < 16384) return 2;
    if (value < 2097152) return 3;
    return 4;
  }

  private estimateSocketWireBytes(mqttBytes: number, direction: TrafficDirection, secure: boolean): number {
    if (mqttBytes <= 0) return 0;
    const websocketHeader = mqttBytes < 126 ? 2 : (mqttBytes < 65536 ? 4 : 10);
    const websocketMask = direction === 'tx' ? 4 : 0;
    let framedBytes = mqttBytes + websocketHeader + websocketMask;
    if (secure) {
      framedBytes += Math.ceil(framedBytes / 16384) * 22;
    }
    const segments = Math.max(1, Math.ceil(framedBytes / 1460));
    const dataHeaders = segments * 40;
    const ackHeaders = Math.ceil(segments / 2) * 40;
    return framedBytes + dataHeaders + ackHeaders;
  }

  private estimateHttpWireBytes(httpBytes: number): number {
    if (httpBytes <= 0) return 0;
    const segments = Math.max(1, Math.ceil(httpBytes / 1460));
    return httpBytes + segments * 40 + Math.ceil(segments / 2) * 40;
  }

  private estimateHttpRequestBytes(method: string, url: string, bodyBytes: number, headers?: any): number {
    let path = url || '/';
    try {
      const parsed = new URL(url, typeof location !== 'undefined' ? location.href : 'http://localhost');
      path = `${parsed.pathname}${parsed.search}`;
    } catch (_error) {
      path = url || '/';
    }
    return this.byteLength(`${method || 'GET'} ${path} HTTP/1.1\r\n`)
      + this.headersByteLength(headers)
      + 2
      + bodyBytes;
  }

  private estimateHttpResponseBytes(status: number, bodyBytes: number, headers?: any): number {
    return this.byteLength(`HTTP/1.1 ${status || 0}\r\n`)
      + this.headersByteLength(headers)
      + 2
      + bodyBytes;
  }

  private headersByteLength(headers: any): number {
    if (!headers) return 0;
    try {
      if (typeof headers.keys === 'function' && typeof headers.get === 'function') {
        return headers.keys().reduce((sum: number, key: string) => {
          return sum + this.byteLength(`${key}: ${headers.get(key) || ''}\r\n`);
        }, 0);
      }
      return Object.keys(headers).reduce((sum, key) => {
        return sum + this.byteLength(`${key}: ${headers[key] || ''}\r\n`);
      }, 0);
    } catch (_error) {
      return 0;
    }
  }

  private readHeaderNumber(headers: any, key: string): number {
    try {
      const value = typeof headers?.get === 'function' ? headers.get(key) : headers?.[key];
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch (_error) {
      return 0;
    }
  }

  private readLatestTransferSize(token: HttpTrafficToken): number {
    try {
      if (typeof performance === 'undefined' || typeof performance.getEntriesByName !== 'function') return 0;
      const entries = performance.getEntriesByName(token.url) as PerformanceResourceTiming[];
      for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index];
        if (entry.startTime + 5 < token.performanceStartedAt) continue;
        return Number(entry.transferSize || 0);
      }
    } catch (_error) {
      return 0;
    }
    return 0;
  }

  private bodyByteLength(value: any): number {
    if (value == null) return 0;
    if (typeof value === 'string') return this.byteLength(value);
    if (value instanceof Uint8Array || value instanceof ArrayBuffer) return this.byteLength(value);
    if (typeof Blob !== 'undefined' && value instanceof Blob) return value.size;
    if (typeof FormData !== 'undefined' && value instanceof FormData) return 0;
    return this.jsonByteLength(value);
  }

  private jsonByteLength(value: any): number {
    if (typeof value === 'undefined') return 0;
    if (typeof value === 'string') {
      const parsed = this.parseJson(value);
      return this.byteLength(parsed == null ? value : JSON.stringify(parsed));
    }
    try {
      return this.byteLength(JSON.stringify(value));
    } catch (_error) {
      return this.byteLength(String(value));
    }
  }

  private byteLength(value: any): number {
    if (value == null) return 0;
    if (value instanceof Uint8Array) return value.byteLength;
    if (value instanceof ArrayBuffer) return value.byteLength;
    const text = typeof value === 'string' ? value : String(value);
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
    return unescape(encodeURIComponent(text)).length;
  }

  private parseJson(value: any): any | null {
    if (value == null || typeof value === 'object') return value;
    if (typeof value !== 'string') return null;
    try {
      return JSON.parse(value);
    } catch (_error) {
      return null;
    }
  }

  private formatPercent(value: number | null): string {
    return value == null || !Number.isFinite(value) ? '-' : `${value.toFixed(2)}%`;
  }
}
