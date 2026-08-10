import * as fs from 'fs';
import { gzipSync } from 'zlib';
import { stringify as zipsonStringify } from 'zipson';
import {
  compactLayouterConfig,
  packLayouterConfig,
  parseLayouterConfigText,
  unpackLayouterConfig
} from '../src/app/core/functions/layouter-config-codec';

function bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function gzipBytes(value: string): number {
  return gzipSync(Buffer.from(value, 'utf8'), { level: 9 }).length;
}

function generatedLayout(widgetCount: number) {
  const dashboard: any[] = [];
  const buttonCount = Math.max(1, widgetCount - 4);
  for (let index = 1; index <= buttonCount; index += 1) {
    dashboard.push({
      type: 'btn', ico: 'fal fa-power-off', mode: 1,
      t0: `按钮${index}`, t1: '', bg: 0, cols: 2, rows: 2,
      key: `b${index}`, x: ((index - 1) % 4) * 2,
      y: Math.floor((index - 1) / 4) * 2 + 1,
      lstyle: 1, clr: '#00A90C'
    });
  }
  dashboard.push(
    { type: 'num', key: 'temperature', t0: '温度', uni: 'C', cols: 2, rows: 2, x: 0, y: buttonCount + 1, clr: '#389BEE' },
    { type: 'ran', key: 'speed_level', t0: '速度', min: 0, max: 100, cols: 4, rows: 1, x: 2, y: buttonCount + 1 },
    { type: 'tex', key: 'status_text', t0: '设备状态', cols: 4, rows: 1, x: 0, y: buttonCount + 3 },
    {
      type: 'cha', key: 'ch1', cols: 8, rows: 3, x: 0, y: buttonCount + 4,
      series: [
        { key: 'temperature.val', text: '温度', color: '#389BEE' },
        { key: 'total_count.val', text: '计数', color: '#00A90C' }
      ]
    }
  );
  return {
    version: '2.0.0',
    config: {
      headerColor: 'transparent',
      headerStyle: 'light',
      background: { img: 'assets/img/headerbg.jpg', isFull: false }
    },
    dashboard,
    actions: dashboard
      .filter(widget => widget.type === 'btn')
      .reduce((items, widget) => items.concat([
        { cmd: { [widget.key]: 'on' }, text: `打开${widget.t0}` },
        { cmd: { [widget.key]: 'off' }, text: `关闭${widget.t0}` }
      ]), []),
    triggers: [],
    rt: []
  };
}

function loadLayout(path: string) {
  return parseLayouterConfigText(fs.readFileSync(path, 'utf8')).data;
}

function elapsedMs(start: [number, number]): number {
  const diff = process.hrtime(start);
  return diff[0] * 1000 + diff[1] / 1000000;
}

function benchmarkLayout(source: string, layout: any) {
  const legacyJson = JSON.stringify(layout);
  const legacyOuter = JSON.stringify({ config: { layouter: legacyJson } });
  const legacyZipson = zipsonStringify(layout);
  const compact = compactLayouterConfig(layout);
  const compactJson = JSON.stringify(compact);
  const compactZipson = zipsonStringify(compact);
  const packed = packLayouterConfig(layout);
  const packedOuter = JSON.stringify({ config: packed });

  const rows = [
    ['legacy-layout-json', legacyJson],
    ['legacy-http-escaped', legacyOuter],
    ['legacy-full-key-zipson', legacyZipson],
    ['v3-short-key-json', compactJson],
    ['v3-short-key-zipson', compactZipson],
    ['v3-adaptive-payload', packed.layouterPayload],
    ['v3-http-envelope', packedOuter]
  ].map(([name, text]) => ({
    name,
    bytes: bytes(text),
    gzipBytes: gzipBytes(text)
  }));

  const iterations = Math.max(8, Math.min(80, Math.round(600 / Math.max(1, layout.dashboard?.length || 1))));
  const heapBefore = process.memoryUsage().heapUsed;
  let peakHeap = heapBefore;
  let encoded = packed;
  const encodeStart = process.hrtime();
  for (let index = 0; index < iterations; index += 1) {
    encoded = packLayouterConfig(layout);
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
  }
  const encodeTotalMs = elapsedMs(encodeStart);

  let restored: any;
  const decodeStart = process.hrtime();
  for (let index = 0; index < iterations; index += 1) {
    restored = unpackLayouterConfig(encoded);
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
  }
  const decodeTotalMs = elapsedMs(decodeStart);

  const normalizedOriginal = parseLayouterConfigText(JSON.stringify(layout)).data;
  const roundTripEqual = JSON.stringify(restored) === JSON.stringify(normalizedOriginal);
  const legacyHttp = rows.find(row => row.name === 'legacy-http-escaped')!;
  const v3Http = rows.find(row => row.name === 'v3-http-envelope')!;

  return {
    source,
    widgetCount: Array.isArray(layout?.dashboard) ? layout.dashboard.length : 0,
    actionCount: Array.isArray(layout?.actions) ? layout.actions.length : 0,
    revision: packed.layouterRevision,
    encoding: packed.layouterEncoding,
    rows,
    ratios: {
      wirePercentOfLegacy: Number((v3Http.bytes / legacyHttp.bytes * 100).toFixed(2)),
      wireSavedPercent: Number(((1 - v3Http.bytes / legacyHttp.bytes) * 100).toFixed(2)),
      gzipPercentOfLegacy: Number((v3Http.gzipBytes / legacyHttp.gzipBytes * 100).toFixed(2)),
      gzipSavedPercent: Number(((1 - v3Http.gzipBytes / legacyHttp.gzipBytes) * 100).toFixed(2))
    },
    performance: {
      iterations,
      encodeAverageMs: Number((encodeTotalMs / iterations).toFixed(3)),
      decodeAverageMs: Number((decodeTotalMs / iterations).toFixed(3)),
      observedHeapIncreaseBytes: Math.max(0, peakHeap - heapBefore),
      roundTripEqual
    }
  };
}

const samples = [
  { source: 'generated-small-8-widgets', layout: generatedLayout(8) },
  { source: 'generated-medium-32-widgets', layout: generatedLayout(32) },
  { source: 'generated-large-96-widgets', layout: generatedLayout(96) }
];

if (process.argv[2]) {
  samples.push({ source: process.argv[2], layout: loadLayout(process.argv[2]) });
}

const result = {
  generatedAt: new Date().toISOString(),
  note: 'TLV is intentionally not estimated for arbitrary layout documents because no production layout TLV schema exists.',
  samples: samples.map(sample => benchmarkLayout(sample.source, sample.layout))
};

console.log(JSON.stringify(result, null, 2));
