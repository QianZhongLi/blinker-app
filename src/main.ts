import { enableProdMode } from '@angular/core';
import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';

import { AppModule } from './app/app.module';
import { environment } from './environments/environment';
import 'zone.js';  
import '@angular/compiler';

declare global {
  interface Window {
    __blinkerDebugLogBridgeInstalled?: boolean;
    __blinkerDebugPush?: (entry: any) => void;
  }
}

function installBlinkerDebugLogBridge() {
  const win = window as any;
  if (win.__blinkerDebugLogBridgeInstalled) return;

  const hostname = String(window.location.hostname || '').toLowerCase();
  const isPrivateHost = hostname === 'localhost'
    || hostname === '127.0.0.1'
    || hostname === '::1'
    || /^10\./.test(hostname)
    || /^192\.168\./.test(hostname)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(hostname);
  let explicitlyEnabled = false;
  try {
    explicitlyEnabled = window.localStorage.getItem('blinker-debug-console-enabled') === 'true';
  } catch (_error) {
    explicitlyEnabled = false;
  }
  if (!isPrivateHost && !explicitlyEnabled) return;

  win.__blinkerDebugLogBridgeInstalled = true;

  const endpoint = `${window.location.protocol}//${window.location.hostname || 'localhost'}:3001/debug/app-log`;
  const original = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
    debug: console.debug.bind(console)
  };
  let queue: any[] = [];
  let timer: any = null;

  const scheduleFlush = (delay = 350) => {
    if (!timer && queue.length) {
      timer = setTimeout(flush, delay);
    }
  };

  const simplify = (value: any) => {
    if (value instanceof Error) {
      return { name: value.name, message: value.message, stack: value.stack };
    }
    if (value instanceof Uint8Array) {
      const bytes = Array.from(value.slice(0, 256));
      return { type: 'Uint8Array', length: value.length, hex: bytes.map(v => v.toString(16).padStart(2, '0')).join('') };
    }
    if (value && value.constructor && value.constructor.name === 'Buffer') {
      const bytes = Array.from(value.slice(0, 256));
      return { type: 'Buffer', length: value.length, hex: bytes.map((v: any) => Number(v).toString(16).padStart(2, '0')).join('') };
    }
    return value;
  };

  const compact = (value: any) => {
    try {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      return text.length > 5000 ? `${text.slice(0, 5000)}...<truncated>` : value;
    } catch (_error) {
      return String(value);
    }
  };

  const flush = () => {
    timer = null;
    if (!queue.length) return;
    const batch = queue.splice(0, 40);
    try {
      fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(batch),
        keepalive: true
      }).catch(() => undefined);
    } catch (_error) {
      // Debug delivery must never interrupt the application.
    } finally {
      scheduleFlush();
    }
  };

  const push = (entry: any) => {
    try {
      queue.push({
        ts: new Date().toISOString(),
        url: window.location.href,
        level: entry?.level || 'info',
        source: entry?.source || 'app',
        message: String(entry?.message || ''),
        data: compact(entry?.data)
      });
      if (queue.length > 200) queue = queue.slice(-200);
      scheduleFlush();
    } catch (_error) {
      // Debug logging must never affect the app itself.
    }
  };

  win.__blinkerDebugPush = push;

  (['log', 'info', 'warn', 'error', 'debug'] as const).forEach(level => {
    console[level] = (...args: any[]) => {
      original[level](...args);
      push({
        level,
        source: 'console',
        message: args.map(arg => {
          if (typeof arg === 'string') return arg;
          try { return JSON.stringify(simplify(arg)); } catch (_error) { return String(arg); }
        }).join(' '),
        data: args.map(simplify)
      });
    };
  });

  window.addEventListener('error', event => {
    push({
      level: 'error',
      source: 'window.onerror',
      message: event.message,
      data: {
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
        error: simplify(event.error)
      }
    });
  });

  window.addEventListener('unhandledrejection', event => {
    push({
      level: 'error',
      source: 'unhandledrejection',
      message: 'Unhandled promise rejection',
      data: simplify(event.reason)
    });
  });
}

installBlinkerDebugLogBridge();

if (environment.production) {
  enableProdMode();
}

platformBrowserDynamic().bootstrapModule(AppModule)
  .catch(err => console.log(err));
