import { GridsterItem } from 'angular-gridster2';

export const LAYOUTER_WIDGET_CLIPBOARD_KEY = 'blinker.layouter.widgetClipboard.v1';
export const LAYOUTER_WIDGET_CLIPBOARD_PREFIX = 'BLINKER_WIDGETS_V1:';

export interface LayouterWidgetClipboard {
  kind: 'blinker-layouter-widgets';
  version: 1;
  copiedAt: number;
  widgets: GridsterItem[];
}

export interface GridDelta {
  x: number;
  y: number;
}

export interface SelectionRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function normalizeSelectionRect(start: GridDelta, end: GridDelta): SelectionRect {
  return {
    left: Math.min(start.x, end.x),
    top: Math.min(start.y, end.y),
    right: Math.max(start.x, end.x),
    bottom: Math.max(start.y, end.y)
  };
}

export function selectionRectsOverlap(first: SelectionRect, second: SelectionRect): boolean {
  return first.left < second.right
    && first.right > second.left
    && first.top < second.bottom
    && first.bottom > second.top;
}

export function widgetsOverlap(first: GridsterItem, second: GridsterItem): boolean {
  return first.x < second.x + second.cols
    && first.x + first.cols > second.x
    && first.y < second.y + second.rows
    && first.y + first.rows > second.y;
}

export function clampGroupDelta(
  widgets: GridsterItem[],
  requested: GridDelta,
  maxCols: number,
  maxRows: number
): GridDelta {
  if (!widgets.length) return { x: 0, y: 0 };

  const minX = Math.min(...widgets.map(widget => Number(widget.x) || 0));
  const minY = Math.min(...widgets.map(widget => Number(widget.y) || 0));
  const maxX = Math.max(...widgets.map(widget => (Number(widget.x) || 0) + (Number(widget.cols) || 1)));
  const maxY = Math.max(...widgets.map(widget => (Number(widget.y) || 0) + (Number(widget.rows) || 1)));

  return {
    x: Math.max(-minX, Math.min(maxCols - maxX, Math.round(requested.x))),
    y: Math.max(-minY, Math.min(maxRows - maxY, Math.round(requested.y)))
  };
}

export function moveGroupToAnchor(
  widgets: GridsterItem[],
  anchor: GridDelta,
  maxCols: number,
  maxRows: number
): GridsterItem[] {
  if (!widgets.length) return [];
  const minX = Math.min(...widgets.map(widget => Number(widget.x) || 0));
  const minY = Math.min(...widgets.map(widget => Number(widget.y) || 0));
  const delta = clampGroupDelta(
    widgets,
    { x: anchor.x - minX, y: anchor.y - minY },
    maxCols,
    maxRows
  );
  return widgets.map(widget => ({
    ...widget,
    x: (Number(widget.x) || 0) + delta.x,
    y: (Number(widget.y) || 0) + delta.y
  }));
}

export function cloneWidgetForClipboard(widget: GridsterItem): GridsterItem {
  const clone = JSON.parse(JSON.stringify(widget || {}));
  Object.keys(clone).forEach(key => {
    if (key.indexOf('__') === 0) delete clone[key];
  });
  delete clone.layerIndex;
  delete clone.dragEnabled;
  delete clone.resizeEnabled;
  return clone;
}

export function createWidgetClipboard(
  widgets: GridsterItem[],
  copiedAt = Date.now()
): LayouterWidgetClipboard {
  return {
    kind: 'blinker-layouter-widgets',
    version: 1,
    copiedAt,
    widgets: widgets.map(cloneWidgetForClipboard)
  };
}

export function serializeWidgetClipboard(clipboard: LayouterWidgetClipboard): string {
  return `${LAYOUTER_WIDGET_CLIPBOARD_PREFIX}${JSON.stringify(clipboard)}`;
}

export function parseWidgetClipboard(raw: string): LayouterWidgetClipboard | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const source = raw.startsWith(LAYOUTER_WIDGET_CLIPBOARD_PREFIX)
    ? raw.slice(LAYOUTER_WIDGET_CLIPBOARD_PREFIX.length)
    : raw;

  try {
    const parsed = JSON.parse(source);
    if (parsed?.kind !== 'blinker-layouter-widgets'
      || parsed?.version !== 1
      || !Array.isArray(parsed?.widgets)
      || parsed.widgets.length === 0) {
      return null;
    }
    return parsed as LayouterWidgetClipboard;
  } catch (error) {
    return null;
  }
}

export function findGroupPasteY(
  widgets: GridsterItem[],
  dashboard: GridsterItem[],
  preferredY: number,
  maxRows: number
): number | null {
  if (!widgets.length) return null;
  const minY = Math.min(...widgets.map(widget => Number(widget.y) || 0));
  const maxY = Math.max(...widgets.map(widget => (Number(widget.y) || 0) + (Number(widget.rows) || 1)));
  const groupHeight = maxY - minY;
  const maxStart = maxRows - groupHeight;
  if (maxStart < 0) return null;

  const canPlaceAt = (startY: number) => widgets.every(widget => {
    const candidate = {
      ...widget,
      y: startY + ((Number(widget.y) || 0) - minY)
    };
    return candidate.y >= 0
      && candidate.y + candidate.rows <= maxRows
      && !dashboard.some(existing => widgetsOverlap(candidate, existing));
  });

  const boundedPreferred = Math.max(0, Math.min(maxStart, Math.round(preferredY)));
  for (let y = boundedPreferred; y <= maxStart; y++) {
    if (canPlaceAt(y)) return y;
  }
  for (let y = 0; y < boundedPreferred; y++) {
    if (canPlaceAt(y)) return y;
  }
  return null;
}
