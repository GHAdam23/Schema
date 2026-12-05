import type { BlockDef, BlockObj, PortDef, Project, Side } from './types';
import { measureText, onFontsChanged } from '../text/fonts';

// Unscaled block layout constants (points).
export const BLK = {
  headerH: 13,
  headerSize: 7.5,
  rowH: 10,
  portSize: 6.5,
  footerH: 13,
  footerSize: 7.5,
  pad: 3,
  minW: 96,
};

export const SEP = ' - ';
/** Narrowest patch panel block. */
export const PANEL_MIN_W = 72;
/** A line under the header with the port count: always on patch panels ("24 PORTS"), on other blocks when rows are hidden. */
export const PANEL_COUNT_H = 9;

export function hasCountLine(def: BlockDef) {
  return !!def.panel || !!def.shown?.hidden;
}

/** The count line's text: "24 PORTS", "24 PORTS · 18 NOT SHOWN". */
export function countText(def: BlockDef) {
  const total = def.shown?.total ?? (def.panel ? def.left.length : def.left.length + def.right.length);
  const hidden = def.shown?.hidden ?? 0;
  return `${total} PORTS` + (hidden ? ` · ${hidden} NOT SHOWN` : '');
}

/** Height above the first port row: the header, plus the count line. */
export function topH(def: BlockDef) {
  return BLK.headerH + (hasCountLine(def) ? PANEL_COUNT_H : 0);
}

export function portText(p: PortDef, side: Side): string {
  const parts = side === 'L' ? [p.name, p.signal, p.connector] : [p.connector, p.signal, p.name];
  return parts.filter((s) => s && s.trim() !== '').join(SEP);
}

export function headerText(def: BlockDef): string {
  return [def.manufacturer, def.model].filter((s) => s.trim() !== '').join(' | ');
}

export interface BlockLayout {
  w: number;
  h: number;
  rows: number;
  colW: number; // width of each column half
}

let layoutCache = new WeakMap<BlockDef, Map<string, BlockLayout>>();
onFontsChanged(() => (layoutCache = new WeakMap()));

export function blockLayout(def: BlockDef, name: string): BlockLayout {
  let m = layoutCache.get(def);
  if (!m) layoutCache.set(def, (m = new Map()));
  const hit = m.get(name);
  if (hit) return hit;
  const rows = Math.max(def.left.length, def.right.length, 1);
  if (def.panel) {
    // Patch panel: one numbered row per port (name centred), lines on either side; footer = name only.
    const nw = Math.max(0, ...def.left.map((p) => measureText(p.name, 'narrow', BLK.portSize)));
    const man = measureText(def.manufacturer, 'narrow', BLK.headerSize);
    const model = measureText(def.model, 'narrow', BLK.headerSize);
    const colW = Math.max(man, model) + BLK.pad * 2 + 2;
    const footer = measureText(name, 'narrow', BLK.footerSize) + BLK.pad * 4;
    const w = Math.ceil(Math.max(PANEL_MIN_W, colW * 2, nw + 40, footer, measureText(countText(def), 'narrow', BLK.portSize) + BLK.pad * 2));
    const res = { w, h: topH(def) + rows * BLK.rowH + BLK.footerH, rows, colW: w / 2 };
    m.set(name, res);
    return res;
  }
  const lw = Math.max(0, ...def.left.map((p) => measureText(portText(p, 'L'), 'narrow', BLK.portSize)));
  const rw = Math.max(0, ...def.right.map((p) => measureText(portText(p, 'R'), 'narrow', BLK.portSize)));
  // Two equal columns split by a centre divider; the header puts the manufacturer over the
  // left column and the model over the right one.
  const man = measureText(def.manufacturer, 'narrow', BLK.headerSize);
  const model = measureText(def.model, 'narrow', BLK.headerSize);
  const colW = Math.max(lw, rw, man, model) + BLK.pad * 2 + 2;
  const footer = measureText(name, 'narrow', BLK.footerSize) + 2 * (measureText('OUT', 'narrow', BLK.footerSize) + BLK.pad * 4);
  const count = hasCountLine(def) ? measureText(countText(def), 'narrow', BLK.portSize) + BLK.pad * 2 : 0;
  const w = Math.ceil(Math.max(BLK.minW, colW * 2, footer, count));
  const h = topH(def) + rows * BLK.rowH + BLK.footerH;
  const res = { w, h, rows, colW: w / 2 };
  m.set(name, res);
  return res;
}

const hiddenCache = new WeakMap<BlockDef, Map<string, BlockDef>>();

/**
 * A placed block's device and the definition it draws: its own port list if it has one,
 * otherwise the device's, minus the rows hidden on this block. `base` is before hiding.
 */
export function blockFor(project: Project, obj: BlockObj) {
  const dev = project.devices[obj.deviceId];
  const base = dev ? project.blockDefs[obj.defId ?? ''] ?? project.blockDefs[dev.defId] : undefined;
  let def = base;
  if (base && obj.hidden?.length) {
    const key = [...obj.hidden].sort().join(',');
    let m = hiddenCache.get(base);
    if (!m) hiddenCache.set(base, (m = new Map()));
    def = m.get(key);
    if (!def) {
      const h = new Set(obj.hidden);
      if (base.panel) {
        // A patch panel row is a pair: hiding either side hides the row.
        const keep = base.left.map((p, i) => !h.has(p.id) && !h.has(base.right[i]?.id));
        const left = base.left.filter((_, i) => keep[i]);
        def = { ...base, left, right: base.right.filter((_, i) => keep[i]), shown: { total: base.left.length, hidden: base.left.length - left.length } };
      } else {
        const left = base.left.filter((p) => !h.has(p.id));
        const right = base.right.filter((p) => !h.has(p.id));
        const total = base.left.length + base.right.length;
        def = { ...base, left, right, shown: { total, hidden: total - left.length - right.length } };
      }
      m.set(key, def);
    }
  }
  return { dev, def, base };
}

export function blockSize(project: Project, obj: BlockObj) {
  const { dev, def } = blockFor(project, obj);
  if (!dev || !def) return { w: 40 * obj.scale, h: 20 * obj.scale };
  const L = blockLayout(def, dev.name);
  return { w: L.w * obj.scale, h: L.h * obj.scale };
}

export function findPort(def: BlockDef, portId: string): { port: PortDef; side: Side; index: number } | null {
  let i = def.left.findIndex((p) => p.id === portId);
  if (i >= 0) return { port: def.left[i], side: 'L', index: i };
  i = def.right.findIndex((p) => p.id === portId);
  if (i >= 0) return { port: def.right[i], side: 'R', index: i };
  return null;
}

/** Port anchor point on the page plus outward direction. */
export function portAnchor(project: Project, obj: BlockObj, portId: string) {
  const { dev, def } = blockFor(project, obj);
  if (!dev || !def) return null;
  const f = findPort(def, portId);
  if (!f) return null;
  const L = blockLayout(def, dev.name);
  const s = obj.scale;
  const y = obj.y + (topH(def) + f.index * BLK.rowH + BLK.rowH / 2) * s;
  const x = f.side === 'L' ? obj.x : obj.x + L.w * s;
  return { x, y, dir: f.side === 'L' ? ([-1, 0] as const) : ([1, 0] as const), side: f.side, port: f.port };
}

/** Rectangle of a port row (for hit-testing and selection highlight). */
export function portRowRect(project: Project, obj: BlockObj, side: Side, index: number) {
  const { dev, def } = blockFor(project, obj);
  if (!dev || !def) return null;
  const L = blockLayout(def, dev.name);
  const s = obj.scale;
  const colW = L.w / 2;
  return {
    x: obj.x + (side === 'L' ? 0 : colW) * s,
    y: obj.y + (topH(def) + index * BLK.rowH) * s,
    w: colW * s,
    h: BLK.rowH * s,
  };
}

/** The other side of a patch panel row (same row, other column), or undefined. */
export function panelPartner(def: BlockDef, portId: string): PortDef | undefined {
  if (!def.panel) return undefined;
  const f = findPort(def, portId);
  if (!f) return undefined;
  return (f.side === 'L' ? def.right : def.left)[f.index];
}
