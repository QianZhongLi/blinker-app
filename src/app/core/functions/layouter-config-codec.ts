import { parse as zipsonParse } from 'zipson';

export interface ParsedLayouterConfig {
  data: any;
  text: string;
  format: 'json' | 'zipson';
}

export function cleanLayouterConfigText(value: any): string {
  return String(value == null ? '' : value)
    .replace(/\uFEFF/g, '')
    .replace(/[\u200B-\u200D\u2060]/g, '')
    .trim();
}

export function parseLayouterConfigText(value: any): ParsedLayouterConfig {
  const original = String(value == null ? '' : value);
  const cleaned = cleanLayouterConfigText(original);
  const candidates = Array.from(new Set([original, cleaned].filter(text => text && text.trim().length > 0)));
  let lastError: any = null;

  for (const text of candidates) {
    try {
      return { data: JSON.parse(text), text, format: 'json' };
    } catch (error) {
      lastError = error;
    }

    try {
      return { data: zipsonParse(text), text, format: 'zipson' };
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error('empty layouter config');
}
