import { utf8ByteLength } from './layouter-config-codec';

export type LayouterValidationSeverity = 'error' | 'warning';

export interface LayouterValidationIssue {
  severity: LayouterValidationSeverity;
  code: string;
  path: string;
  message: string;
}

export interface LayouterValidationResult {
  errors: LayouterValidationIssue[];
  warnings: LayouterValidationIssue[];
}

export interface LayouterDiffSummary {
  added: string[];
  removed: string[];
  changed: string[];
}

const ALLOWED_WIDGET_TYPES = new Set([
  'tex', 'btn', 'num', 'ran', 'col', 'joy', 'deb', 'cha',
  'map', 'tim', 'vid', 'tab', 'inp', 'img'
]);
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const URL_KEYS = new Set(['url', 'src', 'href', 'img']);
const MAX_WIDGETS = 200;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_TREE_DEPTH = 20;
const ALLOWED_ACTION_KEYS = new Set(['cmd', 'text', 'kind', 'key', 'min', 'max', 'step']);
const ALLOWED_TRIGGER_KEYS = new Set(['source', 'source_zh', 'state', 'state_zh']);

export function validateLayouterConfig(value: any): LayouterValidationResult {
  const issues: LayouterValidationIssue[] = [];
  const add = (
    severity: LayouterValidationSeverity,
    code: string,
    path: string,
    message: string
  ) => issues.push({ severity, code, path, message });

  if (value == null) return { errors: [], warnings: [] };
  if (!isPlainObject(value)) {
    add('error', 'ROOT_TYPE', '$', '界面配置根节点必须是对象。');
    return splitIssues(issues);
  }

  let serialized = '';
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    add('error', 'NOT_SERIALIZABLE', '$', '界面配置不能被安全序列化。');
    return splitIssues(issues);
  }
  if (utf8ByteLength(serialized) > MAX_JSON_BYTES) {
    add('error', 'TOO_LARGE', '$', '界面配置超过 2MB 安全上限。');
  }

  inspectTree(value, '$', 0, add);

  const dashboard = value.dashboard;
  if (typeof dashboard !== 'undefined' && !Array.isArray(dashboard)) {
    add('error', 'DASHBOARD_TYPE', '$.dashboard', 'dashboard 必须是组件数组。');
    return splitIssues(issues);
  }

  if (Array.isArray(dashboard)) {
    if (dashboard.length > MAX_WIDGETS) {
      add('error', 'TOO_MANY_WIDGETS', '$.dashboard', `组件数量不能超过 ${MAX_WIDGETS} 个。`);
    }

    const keyIndexes = new Map<string, number[]>();
    const rectangles: Array<{ index: number; x: number; y: number; cols: number; rows: number }> = [];
    dashboard.forEach((widget, index) => {
      const path = `$.dashboard[${index}]`;
      if (!isPlainObject(widget)) {
        add('error', 'WIDGET_TYPE', path, `第 ${index + 1} 个组件不是有效对象。`);
        return;
      }

      const type = String(widget.type || '');
      if (!ALLOWED_WIDGET_TYPES.has(type)) {
        add('error', 'UNKNOWN_WIDGET', `${path}.type`, `第 ${index + 1} 个组件类型“${type || '空'}”无法渲染。`);
      }

      const key = String(widget.key || '').trim();
      if (!key) {
        add('warning', 'MISSING_KEY', `${path}.key`, `第 ${index + 1} 个组件没有键名。`);
      } else {
        const indexes = keyIndexes.get(key) || [];
        indexes.push(index + 1);
        keyIndexes.set(key, indexes);
      }

      const x = finiteInteger(widget.x, 0);
      const y = finiteInteger(widget.y, 0);
      const cols = finiteInteger(widget.cols, 1);
      const rows = finiteInteger(widget.rows, 1);
      const validBounds = x !== null && y !== null && cols !== null && rows !== null
        && x >= 0 && y >= 0 && cols >= 1 && cols <= 8 && rows >= 1 && rows <= 8
        && x + cols <= 8 && y + rows <= 200;
      if (!validBounds) {
        add('error', 'WIDGET_BOUNDS', path, `组件“${key || index + 1}”超出 8 列网格或尺寸无效。`);
      } else {
        rectangles.push({ index, x, y, cols, rows });
      }
    });

    keyIndexes.forEach((indexes, key) => {
      if (indexes.length > 1) {
        add('error', 'DUPLICATE_KEY', '$.dashboard', `组件键名“${key}”重复，位于第 ${indexes.join('、')} 项。`);
      }
    });

    for (let left = 0; left < rectangles.length; left++) {
      for (let right = left + 1; right < rectangles.length; right++) {
        if (!rectanglesOverlap(rectangles[left], rectangles[right])) continue;
        add(
          'warning',
          'WIDGET_OVERLAP',
          '$.dashboard',
          `第 ${rectangles[left].index + 1}、${rectangles[right].index + 1} 个组件占用相同网格，请确认是否为有意分层。`
        );
      }
    }
  }

  ['actions', 'triggers', 'rt'].forEach(key => {
    if (typeof value[key] !== 'undefined' && !Array.isArray(value[key])) {
      add('error', 'LIST_TYPE', `$.${key}`, `${key} 必须是数组。`);
    }
  });

  if (Array.isArray(value.actions)) {
    value.actions.forEach((action, index) => {
      const path = `$.actions[${index}]`;
      if (!isPlainObject(action)) {
        add('error', 'ACTION_TYPE', path, `动作 ${index + 1} 不是有效对象。`);
        return;
      }
      const unknownKeys = Object.keys(action).filter(key => !ALLOWED_ACTION_KEYS.has(key));
      if (unknownKeys.length > 0) {
        add('error', 'ACTION_WHITELIST', path, `动作 ${index + 1} 包含不支持的字段：${unknownKeys.join('、')}。`);
      }
      if (!isPlainObject(action.cmd) || Object.keys(action.cmd).length === 0) {
        add('error', 'ACTION_COMMAND', `${path}.cmd`, `动作 ${index + 1} 缺少 cmd 对象。`);
      } else {
        Object.keys(action.cmd).forEach(key => {
          if (!/^[A-Za-z0-9_.-]{1,64}$/.test(key)) {
            add('error', 'ACTION_COMMAND_KEY', `${path}.cmd`, `动作 ${index + 1} 的命令键名不安全。`);
          }
          if (!isSafeCommandValue(action.cmd[key])) {
            add('error', 'ACTION_COMMAND_VALUE', `${path}.cmd.${key}`, `动作 ${index + 1} 的命令值类型不受支持。`);
          }
        });
      }
    });
  }

  if (Array.isArray(value.triggers)) {
    value.triggers.forEach((trigger, index) => {
      const path = `$.triggers[${index}]`;
      if (!isPlainObject(trigger)) {
        add('error', 'TRIGGER_TYPE', path, `触发器 ${index + 1} 不是有效对象。`);
        return;
      }
      const unknownKeys = Object.keys(trigger).filter(key => !ALLOWED_TRIGGER_KEYS.has(key));
      if (unknownKeys.length > 0) {
        add('error', 'TRIGGER_WHITELIST', path, `触发器 ${index + 1} 包含不支持的字段：${unknownKeys.join('、')}。`);
      }
    });
  }

  return splitIssues(issues);
}

export function summarizeLayouterDiff(before: any, after: any): LayouterDiffSummary {
  const previous = indexWidgets(before);
  const next = indexWidgets(after);
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  next.forEach((entry, key) => {
    if (!previous.has(key)) added.push(entry.label);
    else if (stableJson(previous.get(key).value) !== stableJson(entry.value)) changed.push(entry.label);
  });
  previous.forEach((entry, key) => {
    if (!next.has(key)) removed.push(entry.label);
  });

  return { added, removed, changed };
}

function inspectTree(
  value: any,
  path: string,
  depth: number,
  add: (severity: LayouterValidationSeverity, code: string, path: string, message: string) => void
) {
  if (depth > MAX_TREE_DEPTH) {
    add('error', 'TREE_DEPTH', path, '界面配置嵌套层级过深。');
    return;
  }
  if (value == null || typeof value !== 'object') return;

  if (Array.isArray(value)) {
    value.forEach((item, index) => inspectTree(item, `${path}[${index}]`, depth + 1, add));
    return;
  }

  Object.keys(value).forEach(key => {
    const childPath = `${path}.${key}`;
    if (FORBIDDEN_KEYS.has(key)) {
      add('error', 'FORBIDDEN_KEY', childPath, `检测到不安全字段“${key}”。`);
      return;
    }

    const child = value[key];
    if (URL_KEYS.has(key) && typeof child === 'string' && !isSafeResourceUrl(child)) {
      add('error', 'UNSAFE_URL', childPath, `资源地址使用了不安全或不支持的协议：${shortText(child)}`);
    }
    inspectTree(child, childPath, depth + 1, add);
  });
}

function isSafeResourceUrl(value: string): boolean {
  const url = value.trim();
  if (!url) return true;
  if (url.length > 8192) return false;
  if (/^(https?:\/\/|\/|\.\/|\.\.\/|assets\/|blob:)/i.test(url)) return true;
  if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,/i.test(url)) return true;
  return !/^[a-z][a-z0-9+.-]*:/i.test(url);
}

function isSafeCommandValue(value: any): boolean {
  if (value == null || ['string', 'number', 'boolean'].includes(typeof value)) return true;
  if (!Array.isArray(value) || value.length > 16) return false;
  return value.every(item => item == null || ['string', 'number', 'boolean'].includes(typeof item));
}

function rectanglesOverlap(left: any, right: any): boolean {
  return left.x < right.x + right.cols
    && left.x + left.cols > right.x
    && left.y < right.y + right.rows
    && left.y + left.rows > right.y;
}

function finiteInteger(value: any, fallback: number): number | null {
  if (typeof value === 'undefined' || value === null || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) && Math.floor(number) === number ? number : null;
}

function splitIssues(issues: LayouterValidationIssue[]): LayouterValidationResult {
  return {
    errors: issues.filter(issue => issue.severity === 'error'),
    warnings: issues.filter(issue => issue.severity === 'warning')
  };
}

function isPlainObject(value: any): boolean {
  if (!value || Object.prototype.toString.call(value) !== '[object Object]') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function indexWidgets(config: any): Map<string, { label: string; value: any }> {
  const result = new Map<string, { label: string; value: any }>();
  const dashboard = Array.isArray(config?.dashboard) ? config.dashboard : [];
  dashboard.forEach((widget, index) => {
    const key = String(widget?.key || '').trim();
    const identity = key ? `key:${key}` : `index:${index}`;
    result.set(identity, { label: key || `第 ${index + 1} 个组件`, value: widget });
  });
  return result;
}

function stableJson(value: any): string {
  if (value == null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}

function shortText(value: string): string {
  return value.length > 80 ? `${value.slice(0, 77)}...` : value;
}
