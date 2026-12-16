import type { Draft } from 'immer';
import type {
  Asset,
  BlockDef,
  BlockObj,
  Bundle,
  CalloutObj,
  Connection,
  ContainerObj,
  EllipseObj,
  Endpoint,
  Id,
  ImageObj,
  LineGlue,
  LineObj,
  Page,
  PageObject,
  PageSizeId,
  Project,
  ProjectDevice,
  RackUnitObj,
  RectObj,
  StrokeStyle,
  TagObj,
  TextObj,
} from '../model/types';
import { isPortEndpoint, type TextSizes } from '../model/types';
import { baseBlockScale, projectTextSizes, textSizesFor } from '../model/textSizes';
import { newId } from '../model/ids';
import { cloneDef, newPage } from '../model/project';
import { DEFAULT_BLOCK_BORDER, DEFAULT_LINE, DEFAULT_RECT_BORDER } from '../model/defaults';
import { drawingArea, pageDims } from '../model/pageSize';
import { BLK, blockFor, blockLayout, findPort, panelPartner, portAnchor } from '../model/blockGeometry';
import { LINE_H, lineBox, lineEnds } from '../model/glue';
import { axisOf, objBounds, resolveEndpoint, resolvePageRoutes, straightenDelta, type ResolvedRoute } from '../model/routing';
import { isBox, normDeg, rotOf } from '../model/geom';
import { devicePages, openEndSize, tagRowFit, tagPartner, tagSize, tagTargetPage, tagText } from '../model/tags';
import { calloutTip, labelBox, labelBoxes, labelTAt, withLabelT, type LabelBox } from '../render/buildPage';
import { checkpoint, currentPage, defaultLabel, dropCheckpointIfUnchanged, getState, labelLast, nextLabel, setState, toast, updateProject, type PortRef } from './store';
import { saveLibrary } from '../io/libraryStore';
import { DEFAULT_AUTO_LABEL, formatLabel } from '../model/signals';
import { ACCESSORY_NAMES, fits, isCustom, rackSpecOf, slotsOf, unitSpec } from '../model/rack';

type D = Draft<Project>;

function pageDraft(d: D, pageId = getState().pageId): Draft<Page> {
  return d.pages.find((p) => p.id === pageId) ?? d.pages[0];
}

// ---------------------------------------------------------------------------------------------
// Pages

export function setPage(id: Id) {
  setState({ pageId: id, selection: [], selectedPorts: [] });
}

export function addPage() {
  nextLabel('Add page');
  const s = getState();
  const pg = newPage(`Page ${s.project.pages.length + 1}`, currentPage().size);
  updateProject((d) => {
    const i = d.pages.findIndex((p) => p.id === s.pageId);
    d.pages.splice(i + 1, 0, pg);
  });
  setPage(pg.id);
}

export function duplicatePage(id: Id) {
  nextLabel('Duplicate page');
  const s = getState();
  const src = s.project.pages.find((p) => p.id === id);
  if (!src) return;
  // The copy shows the same devices (instances), like pasting onto another page.
  const copy = copyObjectsInto(s.project, s.project, src.objects, src.connections, 0, 0, src.bundles ?? [], { onPage: null, forceNew: false });
  const pg: Page = { ...newPage(src.name + ' (copy)', src.size), objects: copy.objects, connections: copy.connections, bundles: copy.bundles };
  updateProject((d) => {
    Object.assign(d.devices, copy.devices);
    Object.assign(d.blockDefs, copy.defs);
    const i = d.pages.findIndex((p) => p.id === id);
    d.pages.splice(i + 1, 0, pg as Draft<Page>);
  });
  setPage(pg.id);
}

export function renamePage(id: Id, name: string) {
  nextLabel(`Rename page to "${name}"`);
  updateProject((d) => {
    const p = d.pages.find((p) => p.id === id);
    if (p) p.name = name;
  });
}

export function setPageSize(id: Id, size: PageSizeId, custom?: { w: number; h: number }) {
  nextLabel('Change page size');
  updateProject((d) => {
    const p = d.pages.find((p) => p.id === id);
    if (!p) return;
    if (size === 'custom') {
      // Starts from the size it had (so switching to Custom changes nothing until edited).
      const was = pageDims(d as Project, p as Page);
      p.customSize = custom ?? p.customSize ?? { w: Math.round(was.w), h: Math.round(was.h) };
    } else delete p.customSize;
    p.size = size;
  });
}

export function deletePage(id: Id) {
  const s = getState();
  if (s.project.pages.length <= 1) {
    toast('A project needs at least one page.', 'warn');
    return;
  }
  const i = s.project.pages.findIndex((p) => p.id === id);
  updateProject((d) => {
    d.pages.splice(i, 1);
    gc(d);
  });
  const pages = getState().project.pages;
  if (s.pageId === id) setPage(pages[Math.min(i, pages.length - 1)].id);
}

export function movePage(from: number, to: number) {
  nextLabel('Reorder pages');
  updateProject((d) => {
    const [p] = d.pages.splice(from, 1);
    d.pages.splice(to, 0, p);
  });
}

// ---------------------------------------------------------------------------------------------
// Objects

/** Place a block. `def` may be a library definition (copied into the project) or a project def. */
export function placeBlock(def: BlockDef, x: number, y: number, fromLibrary = true): Id {
  const s = getState();
  let defId = def.id;
  let newDef: BlockDef | null = null;
  if (fromLibrary) {
    // Reuse an existing project copy of this library definition, if unchanged in the project.
    const existing = Object.values(s.project.blockDefs).find((b) => b.libraryId === def.id);
    if (existing) defId = existing.id;
    else {
      newDef = { ...cloneDef(def), libraryId: def.id };
      defId = newDef.id;
    }
  }
  const dev: ProjectDevice = { id: newId('dv'), defId, name: '' };
  const obj: BlockObj = { id: newId('ob'), kind: 'block', deviceId: dev.id, x, y, scale: baseBlockScale(s.project, currentPage()), border: { ...DEFAULT_BLOCK_BORDER } };
  nextLabel(`Add ${dev.name} (${def.manufacturer} ${def.model})`);
  updateProject((d) => {
    if (newDef) d.blockDefs[newDef.id] = newDef;
    d.devices[dev.id] = dev;
    pageDraft(d).objects.push(obj);
  });
  setState({ selection: [obj.id], selectedPorts: [] });
  return obj.id;
}

/** Several library blocks at once (dragged together): stacked downwards from (x, y), one history step. */
export function placeBlocks(defs: BlockDef[], x: number, y: number, gap = 18): Id[] {
  if (defs.length === 1) return [placeBlock(defs[0], x, y)];
  const s = getState();
  const newDefs: BlockDef[] = [];
  const devices: ProjectDevice[] = [];
  const objs: BlockObj[] = [];
  let top = y;
  for (const def of defs) {
    let pdef = Object.values(s.project.blockDefs).find((b) => b.libraryId === def.id) ?? newDefs.find((b) => b.libraryId === def.id);
    if (!pdef) {
      pdef = { ...cloneDef(def), libraryId: def.id };
      newDefs.push(pdef);
    }
    const dev: ProjectDevice = { id: newId('dv'), defId: pdef.id, name: '' };
    devices.push(dev);
    const sc = baseBlockScale(s.project, currentPage());
    objs.push({ id: newId('ob'), kind: 'block', deviceId: dev.id, x, y: top, scale: sc, border: { ...DEFAULT_BLOCK_BORDER } });
    const h = blockLayout(pdef, '').h * sc;
    top = Math.round((top + h + gap) / s.prefs.gridSize) * s.prefs.gridSize;
  }
  nextLabel(`Add ${defs.length} blocks`);
  updateProject((d) => {
    for (const nd of newDefs) d.blockDefs[nd.id] = nd;
    for (const dv of devices) d.devices[dv.id] = dv;
    pageDraft(d).objects.push(...objs);
  });
  setState({ selection: objs.map((o) => o.id), selectedPorts: [] });
  return objs.map((o) => o.id);
}

export function uniqueDeviceName(p: Project, base: string): string {
  // Devices without a friendly name yet ("add friendly name") don't need to be unique.
  if (!base.trim()) return '';
  const names = new Set(Object.values(p.devices).map((d) => d.name));
  if (!names.has(base)) return base;
  const m = base.match(/^(.*?)(\d+)$/);
  const stem = m ? m[1] : base + ' ';
  let n = m ? parseInt(m[2], 10) + 1 : 2;
  while (names.has(stem + n)) n++;
  return stem + n;
}

/** A text box: clicked = grows with its text (no wrap); dragged out to a size (w, h given) = wraps. */
export function addText(x: number, y: number, text = 'Text', w?: number, h?: number): Id {
  nextLabel('Add text box');
  const o: TextObj = {
    id: newId('ob'),
    kind: 'text',
    x,
    y,
    w: w ?? 108,
    h: h ?? 27,
    text,
    fontSize: newTextSize(),
    bold: false,
    align: 'left',
    valign: 'top',
    wrap: w !== undefined,
    color: '#000000',
    border: null,
    fill: null,
  };
  updateProject((d) => {
    pageDraft(d).objects.push(o);
  });
  setState({ selection: [o.id], selectedPorts: [] });
  return o.id;
}

export function addRect(x: number, y: number, w = 108, h = 72): Id {
  nextLabel('Add rectangle');
  const o: RectObj = {
    id: newId('ob'),
    kind: 'rect',
    x,
    y,
    w,
    h,
    border: { ...DEFAULT_RECT_BORDER },
    fill: null,
    text: '',
    fontSize: newTextSize(),
    bold: false,
    align: 'center',
    valign: 'middle',
    color: '#000000',
  };
  updateProject((d) => {
    pageDraft(d).objects.push(o);
  });
  setState({ selection: [o.id], selectedPorts: [] });
  return o.id;
}

/** Font size of newly added text boxes / shapes: the page's default text size. */
function newTextSize() {
  return textSizesFor(getState().project, currentPage()).text;
}
const textDefaults = () => ({ text: '', fontSize: newTextSize(), bold: false, align: 'center' as const, valign: 'middle' as const, color: '#000000' });

export function addEllipse(x: number, y: number, w = 90, h = 54): Id {
  nextLabel('Add ellipse');
  const o: EllipseObj = { id: newId('ob'), kind: 'ellipse', x, y, w, h, border: { ...DEFAULT_RECT_BORDER }, fill: null, ...textDefaults() };
  updateProject((d) => void pageDraft(d).objects.push(o));
  setState({ selection: [o.id], selectedPorts: [] });
  return o.id;
}

/** A labelled grouping frame. Goes behind everything so what's inside stays clickable. */
export function addContainer(x: number, y: number, w = 216, h = 144): Id {
  nextLabel('Add container');
  const o: ContainerObj = {
    id: newId('ob'),
    kind: 'container',
    x,
    y,
    w,
    h,
    border: { color: '#000000', width: 1, dash: 'dashed' },
    fill: null,
    headerFill: '#e2e8f0',
    ...textDefaults(),
    text: 'Container',
    align: 'left',
    bold: true,
  };
  updateProject((d) => void pageDraft(d).objects.unshift(o));
  setState({ selection: [o.id], selectedPorts: [] });
  return o.id;
}

export function addCallout(x: number, y: number, shape: CalloutObj['shape'] = 'box', w?: number, h?: number): Id {
  const cloud = shape === 'cloud';
  nextLabel(cloud ? 'Add thought bubble' : 'Add callout');
  w ??= cloud ? 162 : 108;
  h ??= cloud ? 90 : 36;
  const o: CalloutObj = {
    id: newId('ob'),
    kind: 'callout',
    x,
    y,
    w,
    h,
    border: { color: '#000000', width: 0.75, dash: 'solid' },
    fill: '#ffffff',
    tail: defaultTail(cloud, w, h),
    ...textDefaults(),
    text: 'Note',
    wrap: true,
    shape: cloud ? 'cloud' : undefined,
  };
  updateProject((d) => void pageDraft(d).objects.push(o));
  setState({ selection: [o.id], selectedPorts: [] });
  return o.id;
}

/** Where a new callout points: below-left of a box, below-right of a cloud. */
export function defaultTail(cloud: boolean, w: number, h: number) {
  return cloud ? { x: w + 38, y: h + 20 } : { x: -36, y: h + 24 };
}

export { LINE_H, lineBox, lineEnds };

/** A drawn line / arrow from (x1, y1) to (x2, y2). */
export function addLine(x1: number, y1: number, x2: number, y2: number, arrows: LineObj['arrows'], record = true): Id {
  nextLabel(arrows === 'none' ? 'Add line' : arrows === 'both' ? 'Add double arrow' : 'Add arrow');
  const o: LineObj = { id: newId('ob'), kind: 'line', ...lineBox(x1, y1, x2, y2), border: { color: '#000000', width: 1, dash: 'solid' }, arrows };
  updateProject((d) => void pageDraft(d).objects.push(o), record);
  setState({ selection: [o.id], selectedPorts: [] });
  return o.id;
}

/**
 * Moving a drawn line by itself lets go of what its ends are glued to (unless that moves too).
 * Call inside the move's update.
 */
export function unglueMoved(pg: Draft<Page>, ids: Set<Id>) {
  for (const o of pg.objects) {
    if (o.kind !== 'line' || !o.ends || !ids.has(o.id)) continue;
    const keeps = (g: LineGlue | null) => {
      if (!g) return null;
      if ('connId' in g) {
        const c = pg.connections.find((x) => x.id === g.connId);
        return c && ids.has(c.from.objId) && ids.has(c.to.objId) ? g : null;
      }
      return ids.has(g.objId) ? g : null;
    };
    const ends: [LineGlue | null, LineGlue | null] = [keeps(o.ends[0] as LineGlue | null), keeps(o.ends[1] as LineGlue | null)];
    if (JSON.stringify(ends) !== JSON.stringify(o.ends)) o.ends = ends[0] || ends[1] ? ends : undefined;
  }
}

/**
 * Clicking a port's "used elsewhere" dot: add an off-page reference tag at this port for each
 * line that port has on another page, pointing at what that line goes to there.
 */
export function tagsFromElsewhere(objId: Id, portId: Id) {
  const s = getState();
  const page = currentPage(s);
  const o = page.objects.find((x): x is BlockObj => x.id === objId && x.kind === 'block');
  if (!o) return;
  const targets: TagObj['target'][] = [];
  s.project.pages.forEach((pg) => {
    if (pg === page) return;
    const inst = new Set(pg.objects.filter((x) => x.kind === 'block' && x.deviceId === o.deviceId).map((x) => x.id));
    for (const c of pg.connections) {
      const mine = [c.from, c.to].find((e) => isPortEndpoint(e) && inst.has(e.objId) && e.portId === portId);
      if (!mine) continue;
      const far = mine === c.from ? c.to : c.from;
      const fo = pg.objects.find((x) => x.id === far.objId);
      // The far end: a device's port, or a tag (then where that tag points).
      let t: TagObj['target'] = null;
      if (fo?.kind === 'block' && isPortEndpoint(far)) t = { deviceId: fo.deviceId, portId: far.portId };
      else if (fo?.kind === 'tag' && fo.target) t = { ...fo.target };
      if (t && t.deviceId !== o.deviceId && !targets.some((x) => x?.deviceId === t!.deviceId && x?.portId === t!.portId)) targets.push(t);
    }
  });
  const dev = s.project.devices[o.deviceId];
  const port = blockFor(s.project, o).base && findPort(blockFor(s.project, o).base!, portId)?.port;
  if (!targets.length) {
    toast(`The line${''} from ${dev?.name} ${port?.name ?? ''} on the other page doesn't end at a device — add a tag by hand (G).`, 'warn', 6000);
    return;
  }
  // Skip ones already tagged at this port on this page.
  const existing = page.objects.filter((x): x is TagObj => x.kind === 'tag' && page.connections.some((c) => [c.from, c.to].some((e) => e.objId === x.id) && [c.from, c.to].some((e) => isPortEndpoint(e) && e.objId === objId && e.portId === portId)));
  const todo = targets.filter((t) => !existing.some((x) => x.target?.deviceId === t!.deviceId && x.target?.portId === t!.portId));
  if (!todo.length) {
    toast('This port already has those reference tags.', 'info');
    return;
  }
  const a = portAnchor(s.project, o, portId);
  if (!a) return;
  nextLabel(`Off-page tag${todo.length > 1 ? 's' : ''} at ${dev?.name} ${port?.name ?? ''}`);
  const left = a.dir[0] < 0;
  const made: Id[] = [];
  todo.forEach((t, i) => {
    const tag: TagObj = {
      id: newId('ob'),
      kind: 'tag',
      x: a.x,
      y: a.y,
      target: t,
      dir: 'auto',
      showPort: true,
      note: '',
      border: { color: '#000000', width: 0.75, dash: 'solid' },
      fill: null,
      ...tagRowFit(o.scale),
    };
    const line: Connection = {
      id: newId('cn'),
      from: left ? { objId: tag.id, fx: 1, fy: 0.5 } : { objId, portId },
      to: left ? { objId, portId } : { objId: tag.id, fx: 0, fy: 0.5 },
      bends: null,
      label: '',
      labelT: null,
      style: { ...DEFAULT_LINE },
    };
    updateProject((d) => {
      const pg = pageDraft(d);
      pg.objects.push(tag as Draft<TagObj>);
      pg.connections.push(line as Draft<Connection>);
    }, made.length === 0);
    const sz = tagSize(getState().project, currentPage().objects.find((x) => x.id === tag.id) as TagObj);
    updateProject((d) => {
      const tt = pageDraft(d).objects.find((x) => x.id === tag.id)!;
      tt.x = left ? a.x - PAIR_GAP - sz.w : a.x + PAIR_GAP;
      // Several: stacked below each other (edges touching), the first level with the port.
      tt.y = a.y - sz.h / 2 + i * sz.h;
    }, false);
    made.push(tag.id);
  });
  setState({ selection: made, selectedPorts: [] });
}

/** Add an imported image / PDF page / SVG. The asset is stored in the project. */
export function addImage(asset: Asset, x: number, y: number, name = 'image'): Id {
  const assetId = newId('as');
  const area = drawingArea(getState().project, currentPage());
  // Natural size (PDF/SVG in points, images at 96 dpi), scaled down to fit the drawing area.
  const nat = asset.mime.startsWith('image/') && asset.mime !== 'image/svg+xml' ? { w: asset.w * 0.75, h: asset.h * 0.75 } : { w: asset.w, h: asset.h };
  const k = Math.min(1, (area.w * 0.8) / nat.w, (area.h * 0.8) / nat.h);
  const o: ImageObj = { id: newId('ob'), kind: 'image', x, y, w: Math.round(nat.w * k), h: Math.round(nat.h * k), assetId, border: null };
  nextLabel(`Import ${name}`);
  updateProject((d) => {
    d.assets[assetId] = asset;
    pageDraft(d).objects.push(o);
  });
  setState({ selection: [o.id], selectedPorts: [] });
  return o.id;
}

export function addTag(x: number, y: number, target: TagObj['target'] = null, record = true): Id {
  nextLabel('Add reference tag');
  const o: TagObj = {
    id: newId('ob'),
    kind: 'tag',
    x,
    y,
    target,
    dir: 'auto',
    showPort: true,
    note: '',
    fontSize: 7,
    border: { color: '#000000', width: 0.75, dash: 'solid' },
    fill: null,
  };
  updateProject((d) => void pageDraft(d).objects.push(o), record);
  setState({ selection: [o.id], selectedPorts: [] });
  return o.id;
}

/** Default colour of an open end's severed mark. */
export const OPEN_END_COLOR = '#d00000';
/** How far an open end sits from its port when it isn't placed by hand. */
export const OPEN_STUB = 54;

/**
 * Lines whose far end isn't known yet: from each port a line to an open end (severed mark).
 * Without x/y the open end goes OPEN_STUB out from the port, level with it. One history step.
 */
export function addOpenEnds(items: { objId: Id; portId: Id; x?: number; y?: number }[]): Id[] {
  const s = getState();
  const pg = currentPage(s);
  const made: Id[] = [];
  const lines: Id[] = [];
  const names: string[] = [];
  for (const it of items) {
    const o = pg.objects.find((x) => x.id === it.objId);
    if (o?.kind !== 'block') continue;
    const a = portAnchor(s.project, o, it.portId);
    if (!a) continue;
    const fit = tagRowFit(o.scale);
    const tag: TagObj = {
      id: newId('ob'),
      kind: 'tag',
      x: 0,
      y: 0,
      target: null,
      dir: 'auto',
      showPort: true,
      note: '',
      fontSize: fit.fontSize,
      height: fit.height,
      border: { color: OPEN_END_COLOR, width: 0.75, dash: 'solid' },
      fill: null,
      open: true,
    };
    const sz = openEndSize(tag);
    const left = it.x !== undefined ? it.x < a.x : a.dir[0] < 0;
    const ex = it.x ?? a.x + (left ? -1 : 1) * OPEN_STUB * o.scale;
    const ey = it.y ?? a.y;
    tag.x = left ? ex - sz.w : ex;
    tag.y = ey - sz.h / 2;
    if (!made.length) nextLabel('Open end');
    updateProject((d) => void pageDraft(d).objects.push(tag as Draft<TagObj>), made.length === 0);
    const cid = connect({ objId: it.objId, portId: it.portId }, { objId: tag.id, fx: left ? 1 : 0, fy: 0.5 }, { record: false, quiet: true });
    made.push(tag.id);
    if (cid) lines.push(cid);
    names.push(`${s.project.devices[o.deviceId]?.name ?? ''} ${a.port.name}`.trim());
  }
  if (made.length) labelLast(made.length > 1 ? `${made.length} open ends (${names[0]} … ${names[names.length - 1]})` : `Open end at ${names[0]}`, names.length > 1 ? names : undefined);
  setState({ selection: lines.length ? lines : made, selectedPorts: [] });
  return made;
}

/**
 * The far end of an open-ended line has been found: the line now goes to `to` (a port, a shape or a
 * tag) and the open end is removed. The line keeps its id, label and style. Returns false if not possible.
 */
export function connectOpenEnd(tagId: Id, to: Endpoint, record = true): boolean {
  const s = getState();
  const pg = currentPage(s);
  const c = pg.connections.find((x) => x.from.objId === tagId || x.to.objId === tagId);
  if (!c || to.objId === tagId) return false;
  const other = c.from.objId === tagId ? c.to : c.from;
  if (sameEndpoint(other, to)) return false;
  const [a, b] = orient(s.project, pg, other, to);
  if (isDuplicate(pg, a, b, c.id)) {
    toast('Those ports are already connected.', 'warn');
    return false;
  }
  const warnings = connectionWarnings(s.project, pg, a, b);
  const desc = describeConnection(s.project, pg, { ...c, from: a, to: b });
  updateProject((d) => {
    const p = pageDraft(d);
    const cc = p.connections.find((x) => x.id === c.id)!;
    cc.from = a as Draft<Endpoint>;
    cc.to = b as Draft<Endpoint>;
    cc.bends = null;
    p.objects = p.objects.filter((o) => o.id !== tagId);
    spreadIfShared(p, [a, b]);
  }, record);
  labelLast('Connect open end: ' + desc);
  if (warnings.length) toast(warnings.join(' '), 'warn', 5000);
  const o = pg.objects.find((x) => x.id === to.objId);
  if (o?.kind === 'tag' && o.target?.portId && !o.pairId) syncTagPair(o.id);
  setState({ selection: [c.id], selectedPorts: [] });
  return true;
}

/** Turn an open end into a normal reference tag (then pick where it goes). */
export function openEndToTag(id: Id) {
  patchTag(
    id,
    (t) => {
      t.open = undefined;
      t.border = { color: '#000000', width: 0.75, dash: 'solid' };
    },
    'Make open end a reference tag',
  );
  setState({ selection: [id], modal: { kind: 'tagTarget', objId: id, isNew: false, fromOpen: true } });
}

/**
 * Change a tag. Its width follows its text, so when a line is attached to its right side the
 * right edge stays put (the tag grows away from the line).
 */
export function patchTag(id: Id, fn: (t: Draft<TagObj>) => void, label = 'Change tag') {
  const s = getState();
  const page = currentPage(s);
  const before = page.objects.find((o) => o.id === id);
  if (!before || before.kind !== 'tag') return;
  const w0 = tagSize(s.project, before).w;
  const rightAttached = page.connections.some((c) => [c.from, c.to].some((e) => e.objId === id && !isPortEndpoint(e) && e.fx === 1));
  nextLabel(label);
  updateProject((d) => {
    const t = pageDraft(d).objects.find((o) => o.id === id);
    if (t?.kind === 'tag') fn(t);
  });
  if (!rightAttached) return;
  const after = currentPage().objects.find((o) => o.id === id) as TagObj;
  const dw = tagSize(getState().project, after).w - w0;
  if (dw) updateProject((d) => void (pageDraft(d).objects.find((o) => o.id === id)!.x -= dw), false);
}

export function setTagTarget(id: Id, target: TagObj['target']) {
  const p = getState().project;
  const dev = target && p.devices[target.deviceId];
  const own = p.pages.find((pg) => pg.objects.some((o) => o.id === id));
  const tag = own?.objects.find((o): o is TagObj => o.id === id && o.kind === 'tag');
  // A paired tag pointed at another port: its partner moves to that port (with its line, label and
  // style) instead of being replaced — when the new port's device is drawn on the partner's page.
  const partnerPg = tag?.pairId ? p.pages.find((pg) => pg.objects.some((o) => o.id === tag.pairId)) : undefined;
  const partner = partnerPg?.objects.find((o): o is TagObj => o.id === tag!.pairId && o.kind === 'tag');
  const pconn = partner && partnerPg!.connections.find((c) => c.from.objId === partner.id || c.to.objId === partner.id);
  const inst = target?.portId && partnerPg ? partnerPg.objects.find((o): o is BlockObj => o.kind === 'block' && o.deviceId === target.deviceId) : undefined;
  if (tag && partner && pconn && inst && target?.portId && portAnchor(p, inst, target.portId)) {
    nextLabel(`Point tag to ${dev?.name ?? ''} ${findPort(blockFor(p, inst).def!, target.portId)?.port.name ?? ''} (its matching tag moves along)`.replace(/\s+/g, ' '));
    updateProject((d) => {
      const t = d.pages.find((x) => x.id === own!.id)!.objects.find((o) => o.id === id);
      if (t?.kind === 'tag') {
        const w0 = tagSize(d as Project, t as TagObj).w;
        t.target = target;
        t.auto = undefined;
        keepRightEdge(d, own!.id, t, w0);
      }
      moveTagLineToPort(d, p, partnerPg!.id, partner.id, inst.id, target.portId!);
    });
    return;
  }
  patchTag(
    id,
    (o) => {
      o.target = target;
      o.auto = undefined; // a tag the user points somewhere is theirs
    },
    dev ? `Point tag to ${dev.name}` : 'Clear tag target',
  );
  // A partner made by hand no longer matches: it becomes an open end (its line stays).
  if (partner && !partner.auto)
    updateProject((d) => {
      const pg = d.pages.find((x) => x.id === partnerPg!.id)!;
      const t = pg.objects.find((o) => o.id === partner.id);
      if (t?.kind === 'tag') tagToOpenEnd(d, pg, t);
    }, false);
  syncTagPair(id);
}

/** A tag attached by its right side grows to the left as its text changes (the line end stays put). */
function keepRightEdge(d: D, pageId: Id, t: Draft<TagObj>, w0: number) {
  const pg = d.pages.find((x) => x.id === pageId)!;
  const right = pg.connections.some((c) => [c.from, c.to].some((e) => e.objId === t.id && !isPortEndpoint(e) && e.fx === 1));
  if (right) t.x -= tagSize(d as Project, t as TagObj).w - w0;
}

/**
 * Move the port end of a tag's line to another port (of `blockId`, on the same page) and take the
 * tag along: shifted by as much as the port moved, or — if the new port faces the other way —
 * placed out from it on that side like a new tag. `p` is the project before the change.
 */
function moveTagLineToPort(d: D, p: Project, pageId: Id, tagId: Id, blockId: Id, portId: Id) {
  const pg0 = p.pages.find((x) => x.id === pageId)!;
  const pg = d.pages.find((x) => x.id === pageId)!;
  const t = pg.objects.find((o) => o.id === tagId);
  const c = pg.connections.find((x) => x.from.objId === tagId || x.to.objId === tagId);
  const blk = pg0.objects.find((o): o is BlockObj => o.id === blockId && o.kind === 'block');
  if (t?.kind !== 'tag' || !c || !blk) return;
  const portEnd = c.from.objId === tagId ? c.to : c.from;
  const oldBlk = pg0.objects.find((o): o is BlockObj => o.id === portEnd.objId && o.kind === 'block');
  const oldA = oldBlk && isPortEndpoint(portEnd) ? portAnchor(p, oldBlk, portEnd.portId) : null;
  const newA = portAnchor(p, blk, portId);
  if (!newA) return;
  const w0 = tagSize(d as Project, t as TagObj).w;
  if (t.height !== undefined) Object.assign(t, tagRowFit(blk.scale));
  const left = newA.dir[0] < 0;
  if (oldA && oldA.dir[0] === newA.dir[0]) {
    t.x += newA.x - oldA.x;
    t.y += newA.y - oldA.y;
    keepRightEdge(d, pageId, t, w0);
  } else {
    const sz = tagSize(d as Project, t as TagObj);
    t.x = left ? newA.x - PAIR_GAP - sz.w : newA.x + PAIR_GAP;
    t.y = newA.y - sz.h / 2;
  }
  const portE = { objId: blockId, portId } as Draft<Endpoint>;
  const tagE = { objId: tagId, fx: left ? 1 : 0, fy: 0.5 } as Draft<Endpoint>;
  const flip = (c.from.objId === tagId) !== left;
  c.from = left ? tagE : portE;
  c.to = left ? portE : tagE;
  c.bends = null;
  if (flip && c.labelT !== null) c.labelT = 1 - c.labelT;
}

/**
 * The port a tag's line comes from (on its own page) changes: the line and the tag move to the new
 * port of the same block, and a paired tag elsewhere now points back at the new port. One undo step.
 */
export function setTagOrigin(id: Id, portId: Id) {
  const p = getState().project;
  const pg = currentPage();
  const c = pg.connections.find((x) => x.from.objId === id || x.to.objId === id);
  const portEnd = c && (c.from.objId === id ? c.to : c.from);
  const blk = portEnd && pg.objects.find((o): o is BlockObj => o.id === portEnd.objId && o.kind === 'block');
  if (!c || !blk || !portEnd || !isPortEndpoint(portEnd) || portEnd.portId === portId) return;
  const port = findPort(blockFor(p, blk).def!, portId)?.port;
  nextLabel(`Move tag to ${p.devices[blk.deviceId]?.name ?? ''} ${port?.name ?? ''}`.replace(/\s+/g, ' '));
  const tag = pg.objects.find((o): o is TagObj => o.id === id && o.kind === 'tag');
  updateProject((d) => {
    moveTagLineToPort(d, p, pg.id, id, blk.id, portId);
    if (tag?.pairId) for (const pp of d.pages) for (const o of pp.objects) if (o.id === tag.pairId && o.kind === 'tag' && o.target) o.target = { deviceId: blk.deviceId, portId };
  });
}

const PAIR_GAP = 36;

/**
 * A tag on a line from a port that points to a specific port elsewhere gets a matching tag at that
 * port (on the page where it's drawn), pointing back: "TO (2) DISP-1 HDMI 1" here,
 * "FROM (1) VR-1 SDI OUT 8" there. Re-pointing the tag replaces its automatic partner.
 * Part of the same undo step as the change that triggered it.
 */
function syncTagPair(id: Id, quiet = false) {
  // 1. Drop the old automatic partner (a partner the user made stays, just unlinked).
  updateProject((d) => {
    for (const pg of d.pages) {
      pg.objects = pg.objects.filter((o) => !(o.kind === 'tag' && o.auto && o.pairId === id));
      for (const o of pg.objects) if (o.kind === 'tag' && (o.pairId === id || o.id === id)) delete o.pairId;
    }
    gc(d);
  }, false);
  // 2. Work out whether a partner belongs somewhere.
  const p = getState().project;
  const own = p.pages.find((pg) => pg.objects.some((o) => o.id === id));
  const tag = own?.objects.find((o) => o.id === id);
  if (!own || !tag || tag.kind !== 'tag' || !tag.target?.portId) return;
  const conn = own.connections.find((c) => c.from.objId === id || c.to.objId === id);
  const srcEnd = conn && (conn.from.objId === id ? conn.to : conn.from);
  if (!srcEnd || !isPortEndpoint(srcEnd)) return;
  const srcObj = own.objects.find((o) => o.id === srcEnd.objId);
  if (!srcObj || srcObj.kind !== 'block') return;
  const ti = tagTargetPage(p, tag);
  const tp = p.pages[ti];
  // (The target may be on this same page: it gets its partner tag too.)
  if (!tp) return;
  const target = tag.target;
  const inst = tp.objects.find((o): o is BlockObj => o.kind === 'block' && o.deviceId === target.deviceId);
  if (tp === own && inst?.id === srcObj.id && target.portId === srcEnd.portId) return;
  const a = inst && portAnchor(p, inst, target.portId!);
  if (!inst || !a) return;
  const isTagAtPort = (t: PageObject) =>
    tp.connections.some((c) => [c.from, c.to].some((e) => e.objId === t.id) && [c.from, c.to].some((e) => isPortEndpoint(e) && e.objId === inst.id && e.portId === target.portId));
  // A tag already there pointing back: just link the two.
  const existing = tp.objects.find((o) => o.kind === 'tag' && o.target?.deviceId === srcObj.deviceId && o.target?.portId === srcEnd.portId && isTagAtPort(o));
  if (existing) {
    updateProject((d) => {
      for (const pg of d.pages)
        for (const o of pg.objects) {
          if (o.id === id && o.kind === 'tag') o.pairId = existing.id;
          if (o.id === existing.id && o.kind === 'tag') o.pairId = id;
        }
    }, false);
    return;
  }
  const partner: TagObj = {
    ...tag,
    id: newId('ob'),
    x: a.x,
    y: a.y,
    target: { deviceId: srcObj.deviceId, portId: srcEnd.portId },
    dir: 'auto',
    note: '',
    pairId: id,
    auto: true,
    ...tagRowFit(inst.scale),
  };
  // Inputs (left column) get the tag on the left with the line running tag → port; outputs the reverse.
  const left = a.dir[0] < 0;
  const line: Connection = {
    id: newId('cn'),
    from: left ? { objId: partner.id, fx: 1, fy: 0.5 } : { objId: inst.id, portId: target.portId! },
    to: left ? { objId: inst.id, portId: target.portId! } : { objId: partner.id, fx: 0, fy: 0.5 },
    bends: null,
    label: conn.label,
    labelT: null,
    style: { ...conn.style },
  };
  updateProject((d) => {
    const pg = d.pages.find((x) => x.id === tp.id)!;
    pg.objects.push(partner as Draft<TagObj>);
    pg.connections.push(line as Draft<Connection>);
    for (const o of d.pages.find((x) => x.id === own.id)!.objects) if (o.id === id && o.kind === 'tag') o.pairId = partner.id;
  }, false);
  // Size depends on the text, which needs the tag in place: position it now.
  const placed = getState().project.pages.find((x) => x.id === tp.id)!.objects.find((o) => o.id === partner.id) as TagObj;
  const sz = tagSize(getState().project, placed);
  updateProject((d) => {
    const t = d.pages.find((x) => x.id === tp.id)!.objects.find((o) => o.id === partner.id)!;
    t.x = left ? a.x - PAIR_GAP - sz.w : a.x + PAIR_GAP;
    t.y = a.y - sz.h / 2;
  }, false);
  if (!quiet) toast(`Added the matching tag at ${p.devices[target.deviceId]?.name || p.blockDefs[p.devices[target.deviceId]?.defId ?? '']?.model} ${tp === own ? 'on this page' : `on page ${ti + 1}`}.`);
}

/** Tag properties: add the matching tag at the far end (e.g. after it was deleted). One history step. */
export function addTagPartner(id: Id) {
  checkpoint('Add matching reference tag');
  syncTagPair(id);
  dropCheckpointIfUnchanged();
}

/**
 * Tags made before same-page pairing existed: a tag on a line from a port that points at a port of
 * a device drawn on its own page gets its partner there. Run when a project is opened / restored.
 */
export function repairSameTagPairs() {
  const p = getState().project;
  const todo: Id[] = [];
  for (const pg of p.pages)
    for (const t of pg.objects) {
      if (t.kind !== 'tag' || t.open || t.pairId || !t.target?.portId) continue;
      if (p.pages[tagTargetPage(p, t)] !== pg) continue;
      const c = pg.connections.find((x) => x.from.objId === t.id || x.to.objId === t.id);
      const far = c && (c.from.objId === t.id ? c.to : c.from);
      if (far && isPortEndpoint(far)) todo.push(t.id);
    }
  for (const id of todo) syncTagPair(id, true);
}

/** Go to the page of a tag's device and select the instance there (and its port). */
export function jumpToTag(tag: TagObj) {
  const p = getState().project;
  const pi = tagTargetPage(p, tag);
  if (!tag.target || pi < 0) {
    toast('This tag doesn’t point to a device yet.', 'warn');
    return;
  }
  const pg = p.pages[pi];
  const inst = pg.objects.find((o) => o.kind === 'block' && o.deviceId === tag.target!.deviceId);
  setState({
    pageId: pg.id,
    selection: inst ? [inst.id] : [],
    selectedPorts: inst && tag.target.portId ? [{ objId: inst.id, portId: tag.target.portId }] : [],
  });
}

/** Place another instance of a project device on the current page (same device, so renaming etc. is shared). */
export function placeInstance(deviceId: Id, x: number, y: number): Id | null {
  const s = getState();
  const dev = s.project.devices[deviceId];
  if (!dev) return null;
  const pg = currentPage(s);
  const existing = pg.objects.find((o) => o.kind === 'block' && o.deviceId === deviceId);
  if (existing) {
    toast(`${dev.name} is already on this page.`, 'warn');
    setState({ selection: [existing.id], selectedPorts: [] });
    return null;
  }
  const otherPg = s.project.pages.find((p) => p.objects.some((o) => o.kind === 'block' && o.deviceId === deviceId));
  const other = otherPg?.objects.find((o): o is BlockObj => o.kind === 'block' && o.deviceId === deviceId);
  // Same size relative to each page's block text size.
  const scale = (other ? other.scale / baseBlockScale(s.project, otherPg) : 1) * baseBlockScale(s.project, pg);
  const obj: BlockObj = { id: newId('ob'), kind: 'block', deviceId, x, y, scale, border: { ...(other?.border ?? DEFAULT_BLOCK_BORDER) } };
  nextLabel(`Place ${dev.name} on this page too`);
  updateProject((d) => void pageDraft(d).objects.push(obj));
  setState({ selection: [obj.id], selectedPorts: [] });
  return obj.id;
}

export function setRotation(ids: Id[], deg: number | ((cur: number) => number), record = true) {
  defaultLabel('Rotate');
  patchObjects(
    ids,
    (o) => {
      if (!isBox(o)) return;
      const r = normDeg(typeof deg === 'function' ? deg(o.rot ?? 0) : deg);
      o.rot = Math.round(r * 100) / 100;
      // A line turned by hand lets go of what its ends are glued to (they would pull it back).
      if (o.kind === 'line') delete o.ends;
    },
    record,
  );
}

export function setCurved(ids: Id[], curved: boolean) {
  nextLabel(curved ? 'Curved' : 'Right-angle');
  const set = new Set(ids);
  updateProject((d) => {
    const pg = pageDraft(d);
    for (const c of pg.connections) if (set.has(c.id)) c.curved = curved || undefined;
    for (const b of pg.bundles ?? []) if (set.has(b.id)) b.curved = curved || undefined;
  });
}

/**
 * Delete the selection. With `keepLines` (default), a line from a deleted block / shape to something
 * that stays is kept: its deleted end becomes an open end where the object was. (Cut drops them.)
 */
export function deleteSelection(keepLines = true) {
  const s = getState();
  const page0 = currentPage(s);
  // A selected snake trunk stands for its lines.
  const trunkLines = (page0.bundles ?? []).filter((b) => s.selection.includes(b.id)).flatMap((b) => b.connIds);
  const sel = new Set([...s.selection, ...trunkLines]);
  if (!sel.size) return;
  // Reference tags wired only to what's being deleted go with it.
  for (const t of page0.objects) {
    if (t.kind !== 'tag' || sel.has(t.id)) continue;
    const others = page0.connections.filter((c) => c.from.objId === t.id || c.to.objId === t.id).map((c) => (c.from.objId === t.id ? c.to.objId : c.from.objId));
    if (others.length && others.every((id) => sel.has(id))) sel.add(t.id);
    // A reference tag or open end goes with its line (a deleted tag's partner at the far end
    // becomes an open end below, so the other half of the cable stays, going nowhere known).
    const cs = page0.connections.filter((c) => c.from.objId === t.id || c.to.objId === t.id);
    if (cs.length && cs.every((c) => sel.has(c.id))) sel.add(t.id);
  }
  // Units in a deleted rack go with it.
  for (const o of page0.objects) if (o.kind === 'rackunit' && o.rackId && sel.has(o.rackId)) sel.add(o.id);
  // A deleted reference tag whose line stays becomes an open end (the line keeps going nowhere known).
  const opened = new Set<Id>();
  for (const t of page0.objects) {
    if (t.kind !== 'tag' || t.open || !sel.has(t.id)) continue;
    const keeps = page0.connections.some((c) => (c.from.objId === t.id || c.to.objId === t.id) && !sel.has(c.id) && !sel.has(c.from.objId === t.id ? c.to.objId : c.from.objId));
    if (keeps) {
      sel.delete(t.id);
      opened.add(t.id);
    }
  }
  // A tag's automatic partner at the far end goes too (becomes an open end if it has a line).
  const partners = new Set(page0.objects.filter((o): o is TagObj => o.kind === 'tag' && (sel.has(o.id) || opened.has(o.id)) && !!o.pairId).map((o) => o.pairId!));
  // Lines from a deleted block / shape to something that stays keep going, to an open end.
  const loose: { connId: Id; end: 'from' | 'to'; tag: TagObj; ep: Endpoint }[] = [];
  if (keepLines)
    for (const c of page0.connections) {
      if (sel.has(c.id) || sel.has(c.from.objId) === sel.has(c.to.objId)) continue;
      const end = sel.has(c.from.objId) ? 'from' : 'to';
      const gone = c[end];
      const stay = end === 'from' ? c.to : c.from;
      const go = page0.objects.find((o) => o.id === gone.objId);
      const so = page0.objects.find((o) => o.id === stay.objId);
      if (!go || go.kind === 'tag' || !so || so.kind === 'tag') continue;
      const a = resolveEndpoint(s.project, page0, gone);
      if (!a) continue;
      const fit = tagRowFit(go.kind === 'block' ? go.scale : 1);
      const tag: TagObj = { id: newId('ob'), kind: 'tag', x: 0, y: 0, target: null, dir: 'auto', showPort: true, note: '', fontSize: fit.fontSize, height: fit.height, border: { color: OPEN_END_COLOR, width: 0.75, dash: 'solid' }, fill: null, open: true };
      const sz = openEndSize(tag);
      // The mark sits at the old anchor, on the side the line comes in from.
      let ep: Endpoint;
      if (a.dx !== 0) {
        ep = { objId: tag.id, fx: a.dx < 0 ? 0 : 1, fy: 0.5 };
        tag.x = a.dx < 0 ? a.x : a.x - sz.w;
        tag.y = a.y - sz.h / 2;
      } else {
        ep = { objId: tag.id, fx: 0.5, fy: a.dy < 0 ? 0 : 1 };
        tag.x = a.x - sz.w / 2;
        tag.y = a.dy < 0 ? a.y : a.y - sz.h;
      }
      loose.push({ connId: c.id, end, tag, ep });
    }
  const looseIds = new Set(loose.map((l) => l.connId));
  const page = page0;
  const objs = page.objects.filter((o) => sel.has(o.id));
  const alive = new Set(page.objects.filter((o) => !sel.has(o.id)).map((o) => o.id));
  const lines = page.connections.filter((c) => !looseIds.has(c.id) && (sel.has(c.id) || !alive.has(c.from.objId) || !alive.has(c.to.objId)));
  const openedTags = page0.objects.filter((o) => opened.has(o.id));
  const what = [objs.length + openedTags.length ? plural(objs.length + openedTags.length, 'object') : '', lines.length ? plural(lines.length, 'line') : ''].filter(Boolean).join(', ');
  const nOpen = openedTags.length + loose.length;
  nextLabel(`Delete ${what}${nOpen ? ` (${plural(nOpen, 'line')} left with an open end)` : ''}`, [
    ...objs.map((o) => describeObject(s.project, o)),
    ...openedTags.map((o) => describeObject(s.project, o) + ' → open end'),
    ...lines.map((c) => 'Line: ' + describeConnection(s.project, page, c)),
    ...loose.map((l) => 'Kept with an open end: ' + describeConnection(s.project, page, page.connections.find((c) => c.id === l.connId)!)),
  ]);
  updateProject((d) => {
    const pg = pageDraft(d);
    pg.objects = pg.objects.filter((o) => !sel.has(o.id));
    for (const o of pg.objects) if (o.kind === 'tag' && opened.has(o.id)) tagToOpenEnd(d, pg, o);
    for (const l of loose) {
      pg.objects.push(l.tag as Draft<TagObj>);
      const c = pg.connections.find((x) => x.id === l.connId)!;
      c[l.end] = l.ep as Draft<Endpoint>;
    }
    // A snake whose lines lost a device is dissolved (its lines stay).
    if (loose.length) pg.bundles = (pg.bundles ?? []).filter((b) => !b.connIds.some((id) => looseIds.has(id)));
    const alive = new Set(pg.objects.map((o) => o.id));
    pg.connections = pg.connections.filter((c) => !sel.has(c.id) && alive.has(c.from.objId) && alive.has(c.to.objId));
    pg.bundles = (pg.bundles ?? []).filter((b) => !sel.has(b.id));
    for (const p of d.pages) {
      // Either tag of a pair (made by hand or automatically) takes its partner with it.
      for (const o of p.objects) if (partners.has(o.id) && o.kind === 'tag' && !o.open && !opened.has(o.id) && p.connections.some((c) => c.from.objId === o.id || c.to.objId === o.id)) tagToOpenEnd(d, p, o);
      p.objects = p.objects.filter((o) => !(partners.has(o.id) && o.kind === 'tag' && !o.open));
      for (const o of p.objects) if (o.kind === 'tag' && o.pairId && (sel.has(o.pairId) || opened.has(o.pairId))) delete o.pairId;
    }
    gc(d);
  });
  // Tags elsewhere that went because their device is gone: say so in History.
  const after = new Set(getState().project.pages.flatMap((p) => p.objects.map((o) => o.id)));
  const gone = s.project.pages.flatMap((p, i) => p.objects.filter((o) => o.kind === 'tag' && !after.has(o.id) && !sel.has(o.id)).map((o) => `Tag "${tagText(s.project, o as TagObj)}" (page ${i + 1})`));
  const nowOpen = new Set(getState().project.pages.flatMap((p) => p.objects.filter((o) => o.kind === 'tag' && o.open).map((o) => o.id)));
  const turned = s.project.pages.flatMap((p, i) => p.objects.filter((o) => o.kind === 'tag' && !o.open && nowOpen.has(o.id) && !opened.has(o.id)).map((o) => `Tag "${tagText(s.project, o as TagObj)}" (page ${i + 1})`));
  if (gone.length || turned.length) {
    const last = getState().pastLog[getState().pastLog.length - 1];
    const n = gone.length + turned.length;
    labelLast(last.label + `, ${plural(n, 'linked reference tag')}`, [...(last.details ?? []), ...gone.map((g) => 'Removed: ' + g), ...turned.map((g) => 'Now an open end: ' + g)]);
  }
  setState({ selection: [], selectedPorts: [] });
}

/** Turn a reference tag into an open end in place (its line stays; the side the line attaches to stays put). */
function tagToOpenEnd(d: D, pg: Draft<Page>, t: Draft<TagObj>) {
  const before = tagSize(d as Project, t as TagObj);
  const right = pg.connections.some((c) => [c.from, c.to].some((e) => e.objId === t.id && !isPortEndpoint(e) && e.fx === 1));
  t.open = true;
  t.target = null;
  t.note = '';
  t.dir = 'auto';
  delete t.pairId;
  delete t.auto;
  t.border = { color: OPEN_END_COLOR, width: 0.75, dash: 'solid' };
  if (t.height === undefined) t.height = before.h;
  const after = openEndSize(t as TagObj);
  if (right) t.x += before.w - after.w;
  t.y += (before.h - after.h) / 2;
}

/** Remove unreferenced devices/defs and dangling connections. */
export function gc(d: D) {
  const usedDevices = new Set<string>();
  for (const pg of d.pages) for (const o of pg.objects) if (o.kind === 'block' || o.kind === 'rackunit') usedDevices.add(o.deviceId);
  for (const id of Object.keys(d.devices)) if (!usedDevices.has(id)) delete d.devices[id];
  const usedDefs = new Set(Object.values(d.devices).map((v) => v.defId));
  for (const pg of d.pages) for (const o of pg.objects) if (o.kind === 'block' && o.defId) usedDefs.add(o.defId);
  for (const id of Object.keys(d.blockDefs)) if (!usedDefs.has(id)) delete d.blockDefs[id];
  for (const pg of d.pages) {
    const objs = new Map(pg.objects.map((o) => [o.id, o]));
    pg.connections = pg.connections.filter((c) => endpointAlive(d, objs, c.from) && endpointAlive(d, objs, c.to));
    pruneBundles(pg);
  }
  // Reference tags pointing at a device that no longer exists anywhere: an open end if a line
  // still comes to it, otherwise removed.
  for (const pg of d.pages) {
    for (const o of pg.objects)
      if (o.kind === 'tag' && o.target && !d.devices[o.target.deviceId] && pg.connections.some((c) => c.from.objId === o.id || c.to.objId === o.id)) tagToOpenEnd(d, pg, o);
    pg.objects = pg.objects.filter((o) => !(o.kind === 'tag' && o.target && !d.devices[o.target.deviceId]));
  }
  for (const pg of d.pages) {
    const objs = new Set(pg.objects.map((o) => o.id));
    pg.connections = pg.connections.filter((c) => objs.has(c.from.objId) && objs.has(c.to.objId));
    pruneBundles(pg);
  }
  // Imported images no longer used (the logo is kept).
  const usedAssets = new Set<string>(d.info.logoAssetId ? [d.info.logoAssetId] : []);
  for (const pg of d.pages) for (const o of pg.objects) if (o.kind === 'image' || (o.kind === 'rackunit' && o.assetId)) usedAssets.add(o.assetId!);
  // Uploaded fonts.
  for (const f of [d.fonts?.narrow, d.fonts?.title]) if (f) [f.regular, f.bold].forEach((id) => id && usedAssets.add(id));
  for (const id of Object.keys(d.assets)) if (!usedAssets.has(id)) delete d.assets[id];
}

/** Bundles lose deleted lines; a bundle with fewer than two lines left is dissolved. */
function pruneBundles(pg: Draft<Page>) {
  pg.bundles ??= [];
  const ids = new Set(pg.connections.map((c) => c.id));
  for (const b of pg.bundles) b.connIds = b.connIds.filter((id) => ids.has(id));
  pg.bundles = pg.bundles.filter((b) => b.connIds.length >= 2);
}

function endpointAlive(d: D, objs: Map<string, Draft<PageObject>>, e: Endpoint) {
  const o = objs.get(e.objId);
  if (!o) return false;
  if (!isPortEndpoint(e)) return o.kind !== 'block';
  if (o.kind !== 'block') return false;
  const dev = d.devices[o.deviceId];
  const def = dev && (d.blockDefs[o.defId ?? ''] ?? d.blockDefs[dev.defId]);
  return !!def && !!findPort(def as BlockDef, e.portId);
}

export function moveObjects(ids: Id[], dx: number, dy: number, record: boolean | string = true) {
  if (typeof record === 'string') nextLabel(record);
  else nextLabel('Nudge');
  const s = getState();
  const page = currentPage(s);
  const all = withContents(s.project, page, ids);
  const set = new Set(all);
  const carry = routesToCarry(s.project, page, all);
  updateProject((d) => {
    const pg = pageDraft(d);
    for (const o of pg.objects) {
      if (set.has(o.id)) {
        o.x += dx;
        o.y += dy;
      }
    }
    applyCarry(pg, carry, dx, dy);
    unglueMoved(pg, set);
  }, record !== false);
}

/**
 * Centre the selected objects (as one group) on the page's drawing area — the page minus its
 * margins and title-block column — across ('h'), down ('v') or both.
 */
export function centreOnPage(axis: 'h' | 'v' | 'both') {
  const s = getState();
  const page = currentPage(s);
  const objs = page.objects.filter((o) => s.selection.includes(o.id));
  if (!objs.length) return;
  const bs = objs.map((o) => objBounds(s.project, o));
  const minX = Math.min(...bs.map((b) => b.x));
  const maxX = Math.max(...bs.map((b) => b.x + b.w));
  const minY = Math.min(...bs.map((b) => b.y));
  const maxY = Math.max(...bs.map((b) => b.y + b.h));
  const a = drawingArea(s.project, page);
  const dx = axis === 'v' ? 0 : Math.round((a.x + a.w / 2 - (minX + maxX) / 2) * 100) / 100;
  const dy = axis === 'h' ? 0 : Math.round((a.y + a.h / 2 - (minY + maxY) / 2) * 100) / 100;
  if (!dx && !dy) return;
  moveObjects(objs.map((o) => o.id), dx, dy, axis === 'h' ? 'Center across the page' : axis === 'v' ? 'Center down the page' : 'Center on the page');
}

/** The given objects plus everything inside the selected containers (fully inside its frame). */
export function withContents(project: Project, page: Page, ids: Id[]): Id[] {
  const out = new Set(ids);
  const queue = page.objects.filter((o) => out.has(o.id) && o.kind === 'container');
  while (queue.length) {
    const c = queue.pop()!;
    const b = objBounds(project, c);
    for (const o of page.objects) {
      if (out.has(o.id)) continue;
      const ob = objBounds(project, o);
      if (ob.x >= b.x && ob.y >= b.y && ob.x + ob.w <= b.x + b.w && ob.y + ob.h <= b.y + b.h) {
        out.add(o.id);
        if (o.kind === 'container') queue.push(o);
      }
    }
  }
  return [...out];
}

export interface Carry {
  conns: Map<Id, { bends: number[]; startH: boolean }>;
  bundles: Map<Id, number[]>;
}

/** Manual routes whose ends all move together: they move along instead of stretching. */
export function routesToCarry(project: Project, page: Page, ids: Id[]): Carry {
  const set = new Set(ids);
  const conns: Carry['conns'] = new Map();
  for (const c of page.connections) {
    if (!c.bends || !set.has(c.from.objId) || !set.has(c.to.objId)) continue;
    const a = resolveEndpoint(project, page, c.from);
    if (a) conns.set(c.id, { bends: [...c.bends], startH: axisOf(a) === 'h' });
  }
  const bundles: Carry['bundles'] = new Map();
  for (const b of page.bundles ?? []) {
    if (!b.bends) continue;
    const members = page.connections.filter((c) => b.connIds.includes(c.id));
    if (members.length && members.every((c) => set.has(c.from.objId) && set.has(c.to.objId))) bundles.set(b.id, [...b.bends]);
  }
  return { conns, bundles };
}

const shiftBends = (bends: number[], startH: boolean, dx: number, dy: number) => bends.map((v, i) => v + ((i % 2 === 0) === startH ? dx : dy));

export function applyCarry(pg: Draft<Page>, carry: Carry, dx: number, dy: number) {
  if (!carry.conns.size && !carry.bundles.size) return;
  for (const c of pg.connections) {
    const k = carry.conns.get(c.id);
    if (k) c.bends = shiftBends(k.bends, k.startH, dx, dy);
  }
  for (const b of pg.bundles ?? []) {
    const k = carry.bundles.get(b.id);
    if (k) b.bends = shiftBends(k, true, dx, dy);
  }
}

export function patchObjects(ids: Id[], patch: (o: Draft<PageObject>) => void, record = true) {
  defaultLabel('Change object');
  const set = new Set(ids);
  updateProject((d) => {
    for (const o of pageDraft(d).objects) if (set.has(o.id)) patch(o);
  }, record);
}

export function patchConnections(ids: Id[], patch: (c: Draft<Connection>) => void, record = true) {
  defaultLabel('Change line');
  const set = new Set(ids);
  updateProject((d) => {
    for (const c of pageDraft(d).connections) if (set.has(c.id)) patch(c);
  }, record);
}

export function setStroke(ids: Id[], style: Partial<StrokeStyle>) {
  defaultLabel('Change line/border style');
  const set = new Set(ids);
  updateProject((d) => {
    const pg = pageDraft(d);
    for (const o of pg.objects) {
      if (!set.has(o.id) || o.kind === 'rack' || o.kind === 'rackunit') continue;
      if (o.kind === 'text' || o.kind === 'image') o.border = { ...(o.border ?? { color: '#000000', width: 1, dash: 'solid' }), ...style } as StrokeStyle;
      else o.border = { ...o.border, ...style } as StrokeStyle;
    }
    for (const c of pg.connections) if (set.has(c.id)) c.style = { ...c.style, ...style } as StrokeStyle;
    for (const b of pg.bundles ?? []) if (set.has(b.id)) b.style = { ...b.style, ...style } as StrokeStyle;
  });
}

/**
 * Rename a device (every instance shows the new name). Renaming to the name of another device of
 * the same model offers to make them one device: the friendly name is the device's identity.
 */
export function renameDevice(deviceId: Id, name: string) {
  const p = getState().project;
  const dev = p.devices[deviceId];
  if (!dev) return;
  const other = name.trim() ? Object.values(p.devices).find((d) => d.id !== deviceId && d.name.trim().toLowerCase() === name.trim().toLowerCase()) : undefined;
  if (other) {
    const a = p.blockDefs[dev.defId];
    const b = p.blockDefs[other.defId];
    const sameModel = a && b && a.manufacturer === b.manufacturer && a.model === b.model;
    const pagesA = devicePages(p, deviceId, true);
    const pagesB = devicePages(p, other.id, true);
    const clash = pagesA.some((i) => pagesB.includes(i));
    if (sameModel && !clash) {
      const where = pagesB.map((i) => i + 1).join(', ');
      if (confirm(`"${other.name}" already exists (page ${where}).\n\nOK — it's the same device: show it here too (one name, shared ports).\nCancel — keep them as two separate devices.`)) {
        mergeDevices(deviceId, other.id);
        return;
      }
    } else if (!sameModel) toast(`Another device is already named "${other.name}" (${b?.manufacturer} ${b?.model}).`, 'warn', 5000);
    else toast(`"${other.name}" is already on this page — kept as two devices with the same name.`, 'warn', 5000);
  }
  nextLabel(name ? `Rename device "${dev.name}" → "${name}"` : `Clear the name of "${dev.name}"`);
  updateProject((d) => {
    const dv = d.devices[deviceId];
    if (dv) dv.name = name;
  });
}

/** Make every instance of device `from` an instance of device `into` (lines are kept by port id, else by port name). */
export function mergeDevices(from: Id, into: Id) {
  const p = getState().project;
  const fromDef = p.blockDefs[p.devices[from].defId];
  const intoDef = p.blockDefs[p.devices[into].defId];
  const portMap = new Map<Id, Id>();
  if (fromDef && intoDef) {
    for (const col of ['left', 'right'] as const)
      for (const pt of fromDef[col]) {
        const m = intoDef[col].find((x) => x.id === pt.id) ?? intoDef[col].find((x) => x.name === pt.name);
        if (m) portMap.set(pt.id, m.id);
      }
  }
  const before = p;
  nextLabel(`Merge "${p.devices[from].name}" into "${p.devices[into].name}" (same device)`);
  updateProject((d) => {
    for (const pg of d.pages) {
      const objs = new Set<Id>();
      for (const o of pg.objects) if (o.kind === 'rackunit' && o.deviceId === from) o.deviceId = into;
      for (const o of pg.objects)
        if (o.kind === 'block' && o.deviceId === from) {
          o.deviceId = into;
          objs.add(o.id);
          // Rows hidden by id follow the mapping.
          if (o.hidden) o.hidden = o.hidden.map((h) => portMap.get(h) ?? h);
        }
      for (const c of pg.connections)
        for (const e of [c.from, c.to]) {
          const own = pg.objects.find((o) => o.id === e.objId);
          if (isPortEndpoint(e) && objs.has(e.objId) && !(own?.kind === 'block' && own.defId)) e.portId = portMap.get(e.portId) ?? e.portId;
        }
      for (const o of pg.objects)
        if (o.kind === 'tag' && o.target?.deviceId === from) {
          o.target.deviceId = into;
          if (o.target.portId) o.target.portId = portMap.get(o.target.portId);
        }
    }
    gc(d);
  });
  const lost = lostConnections(before, getState().project);
  if (lost.length) {
    labelLast(`Merge into "${before.devices[into].name}" — ${plural(lost.length, 'connection')} removed`, lost.map((l) => 'Removed: ' + l));
    toast(`${plural(lost.length, 'line')} removed: those ports don't exist on "${before.devices[into].name}". See History.`, 'warn', 8000);
  } else toast(`Now one device: "${before.devices[into].name}".`);
}

/** Split one placed block off into a new device of the same model (e.g. a second console). */
export function makeSeparateDevice(objId: Id, name: string) {
  const s = getState();
  const o = currentPage(s).objects.find((x) => x.id === objId);
  if (!o || o.kind !== 'block') return;
  const dev = s.project.devices[o.deviceId];
  const nd: ProjectDevice = { id: newId('dv'), defId: dev.defId, name: name.trim() || uniqueDeviceName(s.project, dev.name) };
  nextLabel(`Make "${nd.name}" a separate device (was "${dev.name}")`);
  updateProject((d) => {
    d.devices[nd.id] = nd;
    const t = pageDraft(d).objects.find((x) => x.id === objId);
    if (t?.kind === 'block') t.deviceId = nd.id;
  });
}

// ---------------------------------------------------------------------------------------------
// Rows / ports of one placed block

/** Show or hide rows on one block (other instances and the library are unchanged). */
export function setHiddenPorts(objId: Id, hidden: Id[]) {
  const s = getState();
  const page = currentPage(s);
  const o = page.objects.find((x) => x.id === objId);
  if (!o || o.kind !== 'block') return false;
  // Patch panel: a row is both sides.
  const pb = blockFor(s.project, o).base;
  if (pb?.panel) hidden = [...new Set(hidden.flatMap((id) => [id, panelPartner(pb, id)?.id ?? id]))];
  const used = page.connections.flatMap((c) => [c.from, c.to]).filter((e) => isPortEndpoint(e) && e.objId === objId && hidden.includes(e.portId));
  if (used.length) {
    const { base } = blockFor(s.project, o);
    const names = [...new Set(used.map((e) => (base && isPortEndpoint(e) ? findPort(base, e.portId)?.port.name : '') ?? ''))].join(', ');
    toast(`Can't hide ${names}: there's a line on it on this page. Delete the line first.`, 'warn', 6000);
    return false;
  }
  nextLabel(`${hidden.length > (o.hidden?.length ?? 0) ? 'Hide' : 'Show'} rows on ${s.project.devices[o.deviceId]?.name}`);
  // Tags / open ends on this block's ports keep their place relative to their port as rows close up.
  const moves: { tagId: Id; dx: number; dy: number }[] = [];
  const after = { ...o, hidden: hidden.length ? hidden : undefined } as BlockObj;
  for (const c of page.connections) {
    for (const [a, b] of [
      [c.from, c.to],
      [c.to, c.from],
    ] as const) {
      if (!isPortEndpoint(a) || a.objId !== objId || isPortEndpoint(b)) continue;
      if (page.objects.find((x) => x.id === b.objId)?.kind !== 'tag') continue;
      const a0 = portAnchor(s.project, o, a.portId);
      const a1 = portAnchor(s.project, after, a.portId);
      if (a0 && a1 && (a0.x !== a1.x || a0.y !== a1.y)) moves.push({ tagId: b.objId, dx: a1.x - a0.x, dy: a1.y - a0.y });
    }
  }
  updateProject((d) => {
    const pg = pageDraft(d);
    for (const t of pg.objects) {
      if (t.id === objId && t.kind === 'block') t.hidden = hidden.length ? hidden : undefined;
      const m = moves.find((mv) => mv.tagId === t.id);
      if (m) {
        t.x = Math.round((t.x + m.dx) * 100) / 100;
        t.y = Math.round((t.y + m.dy) * 100) / 100;
      }
    }
  });
  return true;
}

/** Save ports edited for this block only: the block gets its own port list (connections keep port ids). */
export function saveInstanceDef(objId: Id, def: BlockDef): string[] {
  const s = getState();
  const o = currentPage(s).objects.find((x) => x.id === objId);
  if (!o || o.kind !== 'block') return [];
  const id = o.defId ?? newId('bd');
  const name = s.project.devices[o.deviceId]?.name;
  const before = s.project;
  updateProject((d) => {
    d.blockDefs[id] = { ...def, id } as Draft<BlockDef>;
    const t = pageDraft(d).objects.find((x) => x.id === objId);
    if (t?.kind === 'block') {
      t.defId = id;
      // Hidden rows that no longer exist are forgotten.
      if (t.hidden) t.hidden = t.hidden.filter((h) => findPort(def, h));
    }
    gc(d);
  }, `Edit ports of ${name} (this block only)`);
  const lost = lostConnections(before, getState().project);
  if (lost.length) labelLast(`Edit ports of ${name} (this block only) — ${plural(lost.length, 'connection')} removed`, lost.map((l) => 'Removed: ' + l));
  return lost;
}

/** Back to the device's shared ports. */
export function revertInstanceDef(objId: Id) {
  const s = getState();
  const o = currentPage(s).objects.find((x) => x.id === objId);
  if (!o || o.kind !== 'block' || !o.defId) return;
  const before = s.project;
  nextLabel(`Use shared ports for ${s.project.devices[o.deviceId]?.name}`);
  updateProject((d) => {
    const t = pageDraft(d).objects.find((x) => x.id === objId);
    if (t?.kind === 'block') delete t.defId;
    gc(d);
  });
  const lost = lostConnections(before, getState().project);
  if (lost.length) {
    labelLast(`Use shared ports for ${before.devices[o.deviceId]?.name} — ${plural(lost.length, 'connection')} removed`, lost.map((l) => 'Removed: ' + l));
    toast(`${plural(lost.length, 'line')} removed (their ports only existed on this block). See History.`, 'warn', 7000);
  }
}

export type AlignMode = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';

export function alignSelection(mode: AlignMode) {
  nextLabel('Align ' + mode);
  const s = getState();
  const page = currentPage();
  const objs = page.objects.filter((o) => s.selection.includes(o.id));
  // Only lines selected: align their labels instead.
  if (objs.length === 0) return alignLabels(mode);
  if (objs.length < 2) return;
  const bs = objs.map((o) => ({ o, b: objBounds(s.project, o) }));
  const minX = Math.min(...bs.map((x) => x.b.x));
  const maxX = Math.max(...bs.map((x) => x.b.x + x.b.w));
  const minY = Math.min(...bs.map((x) => x.b.y));
  const maxY = Math.max(...bs.map((x) => x.b.y + x.b.h));
  updateProject((d) => {
    const pg = pageDraft(d);
    for (const { o, b } of bs) {
      const t = pg.objects.find((x) => x.id === o.id)!;
      // Bounds may differ from x/y (rotated shapes): move by the difference.
      if (mode === 'left') t.x += minX - b.x;
      if (mode === 'right') t.x += maxX - b.w - b.x;
      if (mode === 'hcenter') t.x += (minX + maxX) / 2 - b.w / 2 - b.x;
      if (mode === 'top') t.y += minY - b.y;
      if (mode === 'bottom') t.y += maxY - b.h - b.y;
      if (mode === 'vcenter') t.y += (minY + maxY) / 2 - b.h / 2 - b.y;
    }
  });
}

/**
 * Line up the labels of the selected lines. Left/centre/right put label centres (or edges) on a
 * common x along horizontal runs; top/middle/bottom on a common y along vertical runs.
 */
export function alignLabels(mode: AlignMode) {
  nextLabel('Line up labels');
  const s = getState();
  const page = currentPage();
  const routes = resolvePageRoutes(s.project, page);
  const rs = s.selection.map((id) => routes.get(id)).filter((r): r is ResolvedRoute => !!r && !!r.conn.label && !r.legs);
  const axis: 'x' | 'y' = mode === 'left' || mode === 'hcenter' || mode === 'right' ? 'x' : 'y';
  type Item = { r: ResolvedRoute; idx: number; lb: LabelBox };
  // Which labels line up: lines with one label use it. A line with a label at each end uses the one
  // nearest the reference label (below); if every line has two, start labels line up with start
  // labels and end labels with end labels.
  // Reference: the topmost label (left / centre / right) or the leftmost (top / middle / bottom,
  // labels on vertical runs) — it stays where it is. (It used to be the line selected first, which
  // is arbitrary after a drag-select.)
  const order = (it: Item) => (axis === 'x' ? it.lb.p.y * 1e4 + it.lb.p.x : it.lb.p.x * 1e4 + it.lb.p.y);
  const singles: Item[] = rs.filter((r) => !r.conn.labelEnds).map((r) => ({ r, idx: 0, lb: labelBox(r)! }));
  const doubles = rs.filter((r) => r.conn.labelEnds);
  const groups: Item[][] = [];
  if (singles.length) {
    const ref0 = [...singles].sort((a, b) => order(a) - order(b))[0];
    const c = axis === 'x' ? ref0.lb.p.x : ref0.lb.p.y;
    const near = doubles.map((r) => {
      const bs = labelBoxes(r);
      const k = bs.length > 1 && Math.abs((axis === 'x' ? bs[1].p.x : bs[1].p.y) - c) < Math.abs((axis === 'x' ? bs[0].p.x : bs[0].p.y) - c) ? 1 : 0;
      return { r, idx: k, lb: bs[k] };
    });
    groups.push([...singles, ...near]);
  } else {
    groups.push(doubles.map((r) => ({ r, idx: 0, lb: labelBoxes(r)[0] })));
    groups.push(doubles.map((r) => ({ r, idx: 1, lb: labelBoxes(r)[1] })).filter((x) => x.lb));
  }
  if (!groups.some((g) => g.length >= 2)) {
    toast('Select two or more labelled lines to align their labels.', 'warn');
    return;
  }
  let missed = 0;
  const sets: { id: Id; idx: number; t: number }[] = [];
  for (const items of groups) {
    if (items.length < 2) continue;
    const lo = (i: Item) => (axis === 'x' ? i.lb.box.x : i.lb.box.y);
    const hi = (i: Item) => (axis === 'x' ? i.lb.box.x + i.lb.box.w : i.lb.box.y + i.lb.box.h);
    const minV = Math.min(...items.map(lo));
    const maxV = Math.max(...items.map(hi));
    // Reference (see above) stays put; the others take its left edge, centre or right edge
    // (top / middle / bottom for labels on vertical runs).
    const ref = [...items].sort((a, b) => order(a) - order(b))[0];
    void minV;
    void maxV;
    for (const it of items) {
      if (it === ref) continue;
      // Half its length along the alignment axis once it sits on a run in that direction
      // (a label moving off a vertical run turns horizontal).
      const half = (it.lb.tw + 4) / 2;
      const target = mode === 'left' || mode === 'top' ? lo(ref) + half : mode === 'right' || mode === 'bottom' ? hi(ref) - half : (lo(ref) + hi(ref)) / 2;
      const t = labelTAt(it.r, axis, target, it.lb.p);
      if (t === null) missed++;
      else sets.push({ id: it.r.conn.id, idx: it.idx, t });
    }
  }
  updateProject((d) => {
    for (const c of pageDraft(d).connections) for (const x of sets) if (x.id === c.id) Object.assign(c, withLabelT(c, x.idx, x.t));
  });
  if (missed) toast(`${missed} label(s) could not be moved there — the line has no ${axis === 'x' ? 'horizontal' : 'vertical'} run at that position.`, 'warn', 5000);
}

export function distributeSelection(axis: 'h' | 'v') {
  nextLabel('Distribute');
  const s = getState();
  const page = currentPage();
  const objs = page.objects.filter((o) => s.selection.includes(o.id));
  if (objs.length < 3) return;
  const bs = objs.map((o) => ({ o, b: objBounds(s.project, o) }));
  bs.sort((a, b) => (axis === 'h' ? a.b.x - b.b.x : a.b.y - b.b.y));
  const first = bs[0].b;
  const last = bs[bs.length - 1].b;
  const total = bs.reduce((acc, x) => acc + (axis === 'h' ? x.b.w : x.b.h), 0);
  const span = axis === 'h' ? last.x + last.w - first.x : last.y + last.h - first.y;
  const gapSize = (span - total) / (bs.length - 1);
  updateProject((d) => {
    const pg = pageDraft(d);
    let pos = axis === 'h' ? first.x : first.y;
    for (const { o, b } of bs) {
      const t = pg.objects.find((x) => x.id === o.id)!;
      if (axis === 'h') t.x += pos - b.x;
      else t.y += pos - b.y;
      pos += (axis === 'h' ? b.w : b.h) + gapSize;
    }
  });
}

export function zOrder(mode: 'front' | 'back' | 'forward' | 'backward') {
  nextLabel('Stacking order: ' + mode);
  const sel = new Set(getState().selection);
  updateProject((d) => {
    const pg = pageDraft(d);
    const objs = pg.objects;
    if (mode === 'front') pg.objects = [...objs.filter((o) => !sel.has(o.id)), ...objs.filter((o) => sel.has(o.id))];
    else if (mode === 'back') pg.objects = [...objs.filter((o) => sel.has(o.id)), ...objs.filter((o) => !sel.has(o.id))];
    else if (mode === 'forward') {
      for (let i = objs.length - 2; i >= 0; i--) if (sel.has(objs[i].id) && !sel.has(objs[i + 1].id)) [objs[i], objs[i + 1]] = [objs[i + 1], objs[i]];
    } else {
      for (let i = 1; i < objs.length; i++) if (sel.has(objs[i].id) && !sel.has(objs[i - 1].id)) [objs[i], objs[i - 1]] = [objs[i - 1], objs[i]];
    }
  });
}

export function selectAll() {
  const pg = currentPage();
  setState({ selection: [...pg.objects.map((o) => o.id), ...pg.connections.map((c) => c.id), ...(pg.bundles ?? []).map((b) => b.id)], selectedPorts: [] });
}

// ---------------------------------------------------------------------------------------------
// Clipboard

interface ClipData {
  pageId: Id;
  objects: PageObject[];
  connections: Connection[];
  bundles: Bundle[];
  project: Project;
}
let clip: ClipData | null = null;
let pasteCount = 0;
const pastedOn = new Set<Id>();

export function copySelection() {
  const s = getState();
  const pg = currentPage();
  const sel = new Set(s.selection);
  for (const o of pg.objects) if (o.kind === 'rackunit' && o.rackId && sel.has(o.rackId)) sel.add(o.id);
  const objects = pg.objects.filter((o) => sel.has(o.id));
  if (!objects.length) return;
  const ids = new Set(objects.map((o) => o.id));
  const connections = pg.connections.filter((c) => ids.has(c.from.objId) && ids.has(c.to.objId));
  const cids = new Set(connections.map((c) => c.id));
  const bundles = (pg.bundles ?? []).filter((b) => b.connIds.every((id) => cids.has(id)));
  clip = { pageId: pg.id, objects, connections, bundles, project: s.project };
  pasteCount = 0;
  pastedOn.clear();
}

/**
 * Give the selected lines the next auto-numbers, top to bottom then left to right (by their
 * output end). Lines that already have a label keep it unless `relabel`.
 */
export function numberLines(ids: Id[], relabel = false) {
  const s = getState();
  const pg = currentPage(s);
  const auto = s.project.autoLabel ?? DEFAULT_AUTO_LABEL;
  const routes = resolvePageRoutes(s.project, pg);
  const lines = pg.connections
    .filter((c) => ids.includes(c.id) && (relabel || !c.label))
    .map((c) => ({ c, a: routes.get(c.id)?.s }))
    .sort((p, q) => (p.a?.y ?? 0) - (q.a?.y ?? 0) || (p.a?.x ?? 0) - (q.a?.x ?? 0));
  if (!lines.length) {
    toast('Those lines already have labels.', 'info');
    return;
  }
  const first = formatLabel(auto, auto.next);
  const last = formatLabel(auto, auto.next + lines.length - 1);
  nextLabel(`Number ${plural(lines.length, 'line')} ${first}${lines.length > 1 ? '–' + last : ''}`);
  updateProject((d) => {
    const pgd = pageDraft(d);
    lines.forEach((l, i) => {
      const c = pgd.connections.find((x) => x.id === l.c.id);
      if (c) c.label = formatLabel(auto, auto.next + i);
    });
    d.autoLabel = { ...auto, next: auto.next + lines.length };
  });
}

/** Remove the labels of the given lines. */
export function clearLabels(ids: Id[]) {
  const pg = currentPage();
  const n = pg.connections.filter((c) => ids.includes(c.id) && c.label).length;
  if (!n) return;
  nextLabel(`Clear ${plural(n, 'line label')}`);
  patchConnections(ids, (c) => {
    c.label = '';
    c.labelT = null;
    delete c.labelEndsT;
  });
}

export function hasClipboard() {
  return !!clip;
}

export function cutSelection() {
  copySelection();
  deleteSelection(false);
}

interface CopyOpts {
  /** Page the copies go to (devices already there get a new device); null = a new page. */
  onPage: Page | null;
  /** Always make new devices (Ctrl+Shift+V). */
  forceNew: boolean;
}

/**
 * Copy objects (+ connections and snakes among them) with new ids. A block becomes another
 * instance of the same device when that device isn't on the target page yet (copying to another
 * page shows the same equipment); otherwise — or when forced — it gets a new device.
 */
function copyObjectsInto(
  project: Project,
  src: Project,
  objects: readonly PageObject[],
  connections: readonly Connection[],
  dx: number,
  dy: number,
  bundles: readonly Bundle[],
  opts: CopyOpts,
) {
  const idMap = new Map<string, string>();
  const devices: Record<string, ProjectDevice> = {};
  const defs: Record<string, BlockDef> = {};
  const scratch = { ...project, devices: { ...project.devices } };
  const onPage = new Set(opts.onPage?.objects.filter((o) => o.kind === 'block').map((o) => (o as BlockObj).deviceId) ?? []);
  const inRackOnPage = new Set(opts.onPage?.objects.filter((o): o is RackUnitObj => o.kind === 'rackunit').map((o) => o.deviceId) ?? []);
  const outObjs: PageObject[] = objects.map((o) => {
    const id = newId('ob');
    idMap.set(o.id, id);
    if (o.kind === 'block') {
      const dev = src.devices[o.deviceId];
      let deviceId = o.deviceId;
      if (opts.forceNew || !project.devices[o.deviceId] || onPage.has(o.deviceId)) {
        const nd: ProjectDevice = { id: newId('dv'), defId: dev.defId, name: uniqueDeviceName(scratch, dev.name) };
        devices[nd.id] = nd;
        scratch.devices[nd.id] = nd;
        deviceId = nd.id;
      }
      onPage.add(deviceId);
      // A block with its own port list gets its own copy of it.
      let defId = o.defId;
      if (defId && src.blockDefs[defId]) {
        const c = { ...cloneDef(src.blockDefs[defId]), libraryId: src.blockDefs[defId].libraryId };
        defs[c.id] = c;
        defId = c.id;
      }
      return { ...o, id, deviceId, defId, hidden: o.hidden ? [...o.hidden] : undefined, x: o.x + dx, y: o.y + dy, border: { ...o.border } };
    }
    if (o.kind === 'rackunit' && !src.devices[o.deviceId]) {
      // Rack components and picture-only units: a plain copy.
      return { ...JSON.parse(JSON.stringify(o)), id, x: o.x + dx, y: o.y + dy };
    }
    if (o.kind === 'rackunit') {
      // Same rule as blocks: the same device on another page, a new one where it's already racked.
      const dev = src.devices[o.deviceId];
      let deviceId = o.deviceId;
      if (opts.forceNew || !project.devices[o.deviceId] || inRackOnPage.has(o.deviceId)) {
        const nd: ProjectDevice = { id: newId('dv'), defId: dev.defId, name: uniqueDeviceName(scratch, dev.name) };
        devices[nd.id] = nd;
        scratch.devices[nd.id] = nd;
        deviceId = nd.id;
      }
      inRackOnPage.add(deviceId);
      return { ...o, id, deviceId, x: o.x + dx, y: o.y + dy };
    }
    const copy = { ...JSON.parse(JSON.stringify(o)), id, x: o.x + dx, y: o.y + dy };
    if (copy.kind === 'tag') {
      delete copy.pairId;
      delete copy.auto;
    }
    return copy;
  });
  const outConns: Connection[] = connections.map((c) => {
    const id = newId('cn');
    idMap.set(c.id, id);
    return {
      ...JSON.parse(JSON.stringify(c)),
      id,
      from: { ...c.from, objId: idMap.get(c.from.objId)! },
      to: { ...c.to, objId: idMap.get(c.to.objId)! },
      // Port endpoints always start horizontally, so bends alternate x, y, x...
      bends: c.bends && isPortEndpoint(c.from) ? c.bends.map((v, i) => v + (i % 2 === 0 ? dx : dy)) : null,
    };
  });
  // Callout pointers glued to an object or line: follow the copy of it, or keep pointing at the same spot.
  outObjs.forEach((o, i) => {
    if (o.kind !== 'callout' || !o.tailTo) return;
    const orig = objects[i] as CalloutObj;
    const tt = o.tailTo;
    const to = idMap.get('connId' in tt ? tt.connId : tt.objId);
    if (to) o.tailTo = 'connId' in tt ? { ...tt, connId: to } : { ...tt, objId: to };
    else {
      const tip = calloutTip(src, orig);
      o.tail = { x: tip.x - orig.x, y: tip.y - orig.y };
      delete o.tailTo;
    }
  });
  // Copied racks get the next free tag (AV1 → AV2) so lists can tell them apart.
  const tags = new Set(project.pages.flatMap((pg) => pg.objects.filter((o) => o.kind === 'rack').map((o) => (o as { tag: string }).tag.trim())));
  for (const o of outObjs) {
    if (o.kind !== 'rack' || !o.tag.trim() || !tags.has(o.tag.trim())) continue;
    const m = o.tag.trim().match(/^(.*?)(\d+)$/);
    const stem = m ? m[1] : o.tag.trim() + ' ';
    let n = m ? parseInt(m[2], 10) + 1 : 2;
    while (tags.has(stem + n)) n++;
    o.tag = stem + n;
    tags.add(o.tag);
  }
  // Rack units follow the copy of their rack; copies of units whose rack stays behind go into a free
  // space of that rack when it's on the target page (nearest to the original), else stand on their own.
  let scratchPage = opts.onPage;
  for (const o of outObjs) {
    if (o.kind !== 'rackunit' || !o.rackId) continue;
    const copied = idMap.get(o.rackId);
    if (copied) {
      o.rackId = copied;
      continue;
    }
    const rack = scratchPage?.objects.find((r) => r.id === o.rackId);
    const sp = unitSpec({ ...project, devices: { ...project.devices, ...devices } }, o);
    const slots = slotsOf(sp.width);
    let spot: { u: number; slot: number } | null = null;
    if (rack?.kind === 'rack' && scratchPage && !isCustom(sp)) {
      for (let d = 1; d <= rack.ru && !spot; d++)
        for (const u of [o.u - d * sp.ru, o.u + d * sp.ru, o.u - d, o.u + d])
          for (let sl = 0; sl < slots && !spot; sl++) if (fits(project, scratchPage, rack, u, sp.ru, (o.slot + sl) % slots, slots, new Set())) spot = { u, slot: (o.slot + sl) % slots };
    }
    if (spot && scratchPage) {
      o.u = spot.u;
      o.slot = spot.slot;
      scratchPage = { ...scratchPage, objects: [...scratchPage.objects, o] };
    } else if (rack?.kind === 'rack' && isCustom(sp) && scratchPage) {
      // Shelf gear: next to the original on the same shelf.
      o.at = { x: (o.at?.x ?? 0) + 1, y: o.at?.y ?? 0 };
    } else o.rackId = null;
  }
  // Drawn lines glued to something: follow the copy of it, or let go.
  for (const o of outObjs) {
    if (o.kind !== 'line' || !o.ends) continue;
    o.ends = o.ends.map((g) => {
      if (!g) return null;
      const to = idMap.get('connId' in g ? g.connId : g.objId);
      return to ? ('connId' in g ? { ...g, connId: to } : { ...g, objId: to }) : null;
    }) as [LineGlue | null, LineGlue | null];
  }
  const outBundles: Bundle[] = bundles.map((b) => ({
    ...JSON.parse(JSON.stringify(b)),
    id: newId('bn'),
    connIds: b.connIds.map((id) => idMap.get(id)!),
    bends: b.bends ? b.bends.map((v, i) => v + (i % 2 === 0 ? dx : dy)) : null,
  }));
  return { objects: outObjs, connections: outConns, bundles: outBundles, devices, defs };
}

/**
 * Paste. Blocks pasted onto a page where their device isn't yet become the same device (one
 * friendly name, shared ports); on the same page — or with Ctrl+Shift+V (`newDevices`) — they're
 * new devices of the same model.
 */
export function paste(newDevices = false) {
  nextLabel(newDevices ? 'Paste as new devices' : 'Paste');
  if (!clip) return;
  const s = getState();
  pasteCount++;
  const page = currentPage(s);
  // Same position when going to another page, offset when duplicating on the same page.
  const samePage = clip.pageId === page.id || pastedOn.has(page.id);
  pastedOn.add(page.id);
  const off = samePage || newDevices ? 18 * pasteCount : 0;
  // Bring over block defs if pasting from another project.
  const defs: Record<string, BlockDef> = {};
  for (const o of clip.objects) {
    if (o.kind !== 'block' && o.kind !== 'rackunit') continue;
    const dev = clip.project.devices[o.deviceId];
    if (dev && !s.project.blockDefs[dev.defId]) defs[dev.defId] = clip.project.blockDefs[dev.defId];
  }
  // Images bring their assets along (e.g. pasting from another project).
  const assets: Record<string, Asset> = {};
  for (const o of clip.objects) {
    const aid = o.kind === 'image' ? o.assetId : o.kind === 'rackunit' ? o.assetId : undefined;
    if (aid && !s.project.assets[aid] && clip.project.assets[aid]) assets[aid] = clip.project.assets[aid];
  }
  const copy = copyObjectsInto(s.project, clip.project, clip.objects, clip.connections, off, off, clip.bundles, { onPage: page, forceNew: newDevices });
  const reused = copy.objects.filter((o) => o.kind === 'block' && s.project.devices[o.deviceId]).length;
  updateProject((d) => {
    Object.assign(d.blockDefs, defs, copy.defs);
    Object.assign(d.devices, copy.devices);
    Object.assign(d.assets, assets);
    const pg = pageDraft(d);
    pg.objects.push(...(copy.objects as Draft<PageObject>[]));
    pg.connections.push(...(copy.connections as Draft<Connection>[]));
    (pg.bundles ??= []).push(...(copy.bundles as Draft<Bundle>[]));
  });
  setState({ selection: [...copy.objects.map((o) => o.id), ...copy.connections.map((c) => c.id), ...copy.bundles.map((b) => b.id)], selectedPorts: [] });
  if (reused) toast(`${plural(reused, 'block')} pasted as the same device${reused === 1 ? '' : 's'} (shared name). Ctrl+Shift+V pastes new devices instead.`, 'info', 5000);
}

export function duplicateSelection() {
  copySelection();
  paste();
}

// ---------------------------------------------------------------------------------------------
// Connections

export function portInfo(project: Project, page: Page, e: Endpoint) {
  if (!isPortEndpoint(e)) return null;
  const o = page.objects.find((x) => x.id === e.objId);
  if (!o || o.kind !== 'block') return null;
  const { dev, def } = blockFor(project, o);
  if (!def || !dev) return null;
  const f = findPort(def, e.portId);
  return f ? { ...f, device: dev } : null;
}

function sameEndpoint(a: Endpoint, b: Endpoint) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Normalize a line's ends so it runs from the output towards the input. */
function orient(project: Project, pg: Page, from: Endpoint, to: Endpoint): [Endpoint, Endpoint] {
  const pa = portInfo(project, pg, from);
  const pb = portInfo(project, pg, to);
  if (pa && pb && pa.port.dir === 'IN' && pb.port.dir !== 'IN') return [to, from];
  if (pa && !pb && pa.port.dir === 'IN') return [to, from];
  return [from, to];
}

/** Create a connection. Returns the new id, or null if rejected. Signal mismatches only warn. */
/**
 * The same two ends already joined by a line. Only port-to-port lines count: lines to a shape
 * (a device drawn as a rectangle) may share a side — e.g. two speaker cables from one amp output
 * into one cabinet — and are spread along it.
 */
function isDuplicate(pg: Page, a: Endpoint, b: Endpoint, exceptId?: Id) {
  if (!isPortEndpoint(a) || !isPortEndpoint(b)) return false;
  return pg.connections.some((x) => x.id !== exceptId && ((sameEndpoint(x.from, a) && sameEndpoint(x.to, b)) || (sameEndpoint(x.from, b) && sameEndpoint(x.to, a))));
}

/** A second line arriving at the same point of a shape: spread the lines along that side (unless turned off). */
function spreadIfShared(pg: Draft<Page>, ends: Endpoint[]) {
  for (const e of ends) {
    if (isPortEndpoint(e) || !('fx' in e)) continue;
    const o = pg.objects.find((x) => x.id === e.objId);
    if (!o || !['rect', 'text', 'ellipse', 'container'].includes(o.kind) || (o as { stagger?: boolean }).stagger !== undefined) continue;
    const n = pg.connections.filter((c) => [c.from, c.to].some((x) => !isPortEndpoint(x) && 'fx' in x && x.objId === e.objId && x.fx === e.fx && x.fy === e.fy)).length;
    if (n >= 2) (o as { stagger?: boolean }).stagger = true;
  }
}

export function connect(from: Endpoint, to: Endpoint, opts: { record?: boolean; quiet?: boolean } = {}): Id | null {
  const s = getState();
  const pg = currentPage();
  if (from.objId === to.objId && sameEndpoint(from, to)) return null;
  const [a, b] = orient(s.project, pg, from, to);
  if (isDuplicate(pg, a, b)) {
    if (!opts.quiet) toast('Those ports are already connected.', 'warn');
    return null;
  }
  const warnings = connectionWarnings(s.project, pg, a, b);
  const auto = s.project.autoLabel;
  const c: Connection = { id: newId('cn'), from: a, to: b, bends: null, label: auto?.on ? formatLabel(auto, auto.next) : '', labelT: null, style: { ...DEFAULT_LINE } };
  nextLabel('Connect ' + describeConnection(s.project, pg, c));
  updateProject((d) => {
    pageDraft(d).connections.push(c);
    if (auto?.on && d.autoLabel) d.autoLabel.next++;
    spreadIfShared(pageDraft(d), [a, b]);
  }, opts.record ?? true);
  if (warnings.length && !opts.quiet) toast(warnings.join(' '), 'warn', 5000);
  // A line drawn to a tag that already points at a port: add its partner at the far end.
  for (const e of [a, b]) {
    const o = pg.objects.find((x) => x.id === e.objId);
    if (o?.kind === 'tag' && o.target?.portId && !o.pairId) syncTagPair(o.id);
  }
  return c.id;
}

/**
 * Move one end of an existing line to another port / shape / tag. The line keeps its id, label,
 * style and its other end; its route goes back to automatic. A tag at the other end that is paired
 * follows: its partner now points at the new port. One undo step.
 */
export function reconnectEnd(connId: Id, end: 0 | 1, to: Endpoint): boolean {
  const s = getState();
  const pg = currentPage(s);
  const c = pg.connections.find((x) => x.id === connId);
  if (!c) return false;
  const moving = end === 0 ? c.from : c.to;
  const fixed = end === 0 ? c.to : c.from;
  if (sameEndpoint(moving, to) || sameEndpoint(fixed, to)) return false;
  if (to.objId === fixed.objId && !isPortEndpoint(to)) return false;
  const [a, b] = orient(s.project, pg, fixed, to);
  if (isDuplicate(pg, a, b, c.id)) {
    toast('Those ports are already connected.', 'warn');
    return false;
  }
  // Was the line's direction turned round? Then its label positions are measured from the other end.
  const flipped = (end === 1) !== (a === fixed);
  const warnings = connectionWarnings(s.project, pg, a, b);
  const toObj = pg.objects.find((o) => o.id === to.objId);
  const toBlock = toObj?.kind === 'block' && isPortEndpoint(to) ? toObj : null;
  const oldObj = pg.objects.find((o) => o.id === moving.objId);
  const desc = describeConnection(s.project, pg, { ...c, from: a, to: b });
  nextLabel('Move line end: ' + desc);
  updateProject((d) => {
    const p = pageDraft(d);
    const cc = p.connections.find((x) => x.id === c.id)!;
    cc.from = a as Draft<Endpoint>;
    cc.to = b as Draft<Endpoint>;
    cc.bends = null;
    if (flipped) {
      if (cc.labelT !== null) cc.labelT = 1 - cc.labelT;
      if (cc.labelEndsT) cc.labelEndsT = [cc.labelEndsT[1], cc.labelEndsT[0]];
    }
    // Left a snake's pair of objects: it's no longer one of the snake's lines.
    if (to.objId !== moving.objId) for (const bn of p.bundles ?? []) bn.connIds = bn.connIds.filter((id) => id !== c.id);
    pruneBundles(p);
    // An open end the line came from has nothing left to mark.
    if (oldObj?.kind === 'tag' && oldObj.open && !p.connections.some((x) => x.from.objId === oldObj.id || x.to.objId === oldObj.id)) p.objects = p.objects.filter((o) => o.id !== oldObj.id);
    // The tag at the other end, if paired: its partner points back at where the line now starts.
    const ft = p.objects.find((o) => o.id === fixed.objId);
    if (ft?.kind === 'tag' && ft.pairId && toBlock) {
      for (const pp of d.pages) for (const o of pp.objects) if (o.id === ft.pairId && o.kind === 'tag') o.target = { deviceId: toBlock.deviceId, portId: (to as { portId: Id }).portId };
    }
    spreadIfShared(p, [a, b]);
  });
  if (warnings.length) toast(warnings.join(' '), 'warn', 5000);
  if (toObj?.kind === 'tag' && toObj.target?.portId && !toObj.pairId) syncTagPair(toObj.id);
  setState({ selection: [c.id], selectedPorts: [] });
  return true;
}

export function connectionWarnings(project: Project, page: Page, a: Endpoint, b: Endpoint): string[] {
  const pa = portInfo(project, page, a);
  const pb = portInfo(project, page, b);
  const w: string[] = [];
  if (pa && pb) {
    if (pa.port.signal && pb.port.signal && pa.port.signal.toUpperCase() !== pb.port.signal.toUpperCase())
      w.push(`Signal mismatch: ${pa.port.signal} → ${pb.port.signal}.`);
  }
  return w;
}

/** Ports sorted in display order (left column then right column, top to bottom). */
function sortPorts(project: Project, page: Page, refs: PortRef[]) {
  return refs
    .map((r) => ({ r, info: portInfo(project, page, r) }))
    .filter((x) => x.info)
    .sort((a, b) => (a.info!.side === b.info!.side ? a.info!.index - b.info!.index : a.info!.side === 'L' ? -1 : 1));
}

export function rangeConnectAvailable(): boolean {
  const s = getState();
  const objs = new Set(s.selectedPorts.map((p) => p.objId));
  return objs.size === 2 && s.selectedPorts.length >= 2;
}

/** Connect several port pairs as one history step (multi-port drag). */
export function connectPairs(pairs: [Endpoint, Endpoint][], skipped = 0) {
  const s = getState();
  const pg = currentPage(s);
  let made = 0;
  const warns = new Set<string>();
  const ids: Id[] = [];
  for (const [a, b] of pairs) {
    connectionWarnings(s.project, pg, a, b).forEach((w) => warns.add(w));
    const id = connect(a, b, { record: made === 0, quiet: true });
    if (id) {
      made++;
      ids.push(id);
    }
  }
  if (made) labelLast(`Connect ${plural(made, 'line')}`);
  if (skipped) warns.add(`${plural(skipped, 'port')} had no row to go to on the target block.`);
  if (warns.size || made > 1) toast(`${plural(made, 'line')} connected.` + (warns.size ? ' ' + [...warns].join(' ') : ''), warns.size ? 'warn' : 'info', warns.size ? 6000 : 3000);
  setState({ selection: ids, selectedPorts: [] });
}

export function rangeConnect() {
  const s = getState();
  const pg = currentPage();
  const objIds = [...new Set(s.selectedPorts.map((p) => p.objId))];
  if (objIds.length !== 2) {
    toast('Range connect: select ports on exactly two blocks (Shift/Ctrl-click port rows).', 'warn');
    return;
  }
  let A = sortPorts(s.project, pg, s.selectedPorts.filter((p) => p.objId === objIds[0]));
  let B = sortPorts(s.project, pg, s.selectedPorts.filter((p) => p.objId === objIds[1]));
  // Source = the side with more outputs.
  const outs = (xs: typeof A) => xs.filter((x) => x.info!.port.dir === 'OUT').length;
  if (outs(B) > outs(A)) [A, B] = [B, A];
  const n = Math.min(A.length, B.length);
  let made = 0;
  const warns = new Set<string>();
  for (let i = 0; i < n; i++) {
    const w = connectionWarnings(s.project, pg, A[i].r, B[i].r);
    w.forEach((x) => warns.add(x));
    const id = connect(A[i].r, B[i].r, { record: made === 0, quiet: true });
    if (id) made++;
  }
  if (made) labelLast(`Range connect: ${plural(made, 'line')}`);
  if (A.length !== B.length) warns.add(`Port counts differ (${A.length} vs ${B.length}); connected ${n} pairs.`);
  toast(`Range connect: ${made} connection${made === 1 ? '' : 's'} created.` + (warns.size ? ' ' + [...warns].join(' ') : ''), warns.size ? 'warn' : 'info', 6000);
  setState({ selectedPorts: [] });
}

// ---------------------------------------------------------------------------------------------
// Block definitions

/**
 * Save an edited project-local definition (affects all devices using it). Returns descriptions of
 * connections that were removed because their ports no longer exist (also listed in History).
 */
export function saveProjectDef(def: BlockDef, label = `Edit block definition ${def.manufacturer} ${def.model}`): string[] {
  const before = getState().project;
  updateProject((d) => {
    d.blockDefs[def.id] = def as Draft<BlockDef>;
    gc(d);
  }, label);
  const lost = lostConnections(before, getState().project);
  if (lost.length) labelLast(`${label} — ${plural(lost.length, 'connection')} removed`, lost.map((l) => 'Removed: ' + l));
  return lost;
}

/** Connections present in `a` but not in `b`, described. */
export function lostConnections(a: Project, b: Project): string[] {
  const alive = new Set(b.pages.flatMap((p) => p.connections.map((c) => c.id)));
  return a.pages.flatMap((p, i) => p.connections.filter((c) => !alive.has(c.id)).map((c) => `${describeConnection(a, p, c)} (page ${i + 1})`));
}

export function plural(n: number, w: string) {
  return `${n} ${w}${n === 1 ? '' : 's'}`;
}

function endpointText(p: Project, page: Page, e: Endpoint) {
  const info = portInfo(p, page, e);
  if (info) return `${info.device.name} ${info.port.name}`.trim();
  const o = page.objects.find((x) => x.id === e.objId);
  return o ? describeObject(p, o) : '?';
}

export function describeConnection(p: Project, page: Page, c: Connection) {
  return `${endpointText(p, page, c.from)} → ${endpointText(p, page, c.to)}${c.label ? ` [${c.label}]` : ''}`;
}

const KIND_NAMES: Record<PageObject['kind'], string> = {
  block: 'Block',
  text: 'Text box',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  container: 'Container',
  callout: 'Callout',
  image: 'Image',
  tag: 'Tag',
  line: 'Line',
  rack: 'Rack',
  rackunit: 'Rack unit',
};

export function kindName(o: PageObject) {
  return KIND_NAMES[o.kind];
}

export function describeObject(p: Project, o: PageObject) {
  if (o.kind === 'block') {
    const dev = p.devices[o.deviceId];
    return dev?.name || (dev && p.blockDefs[o.defId ?? dev.defId]?.model) || 'block';
  }
  if (o.kind === 'tag') return o.open ? 'Open end' : `Tag "${tagText(p, o)}"`;
  if (o.kind === 'image') return 'Image';
  if (o.kind === 'line') return o.arrows === 'none' ? 'Line' : o.arrows === 'both' ? 'Double arrow' : 'Arrow';
  if (o.kind === 'rack') return 'Rack' + (o.tag.trim() || o.name.trim() ? ` "${(o.tag.trim() || o.name.trim()).slice(0, 24)}"` : '');
  if (o.kind === 'rackunit') return 'Rack unit ' + (p.devices[o.deviceId]?.name ?? '');
  if (o.kind === 'callout' && o.shape === 'cloud') return 'Thought bubble' + (o.text.trim() ? ` "${o.text.trim().split('\n')[0].slice(0, 24)}"` : '');
  const t = o.text?.trim().split('\n')[0].slice(0, 24);
  return KIND_NAMES[o.kind] + (t ? ` "${t}"` : '');
}

/** Replace a project definition with the current library version (by libraryId). */
export function updateFromLibrary(defId: Id, libId?: Id) {
  const s = getState();
  const pd = s.project.blockDefs[defId];
  if (!pd) return;
  const lib =
    s.library.find((l) => l.id === (libId ?? pd.libraryId)) ??
    s.library.find((l) => l.manufacturer === pd.manufacturer && l.model === pd.model);
  if (!lib) {
    toast('No matching library block found.', 'warn');
    return;
  }
  // Keep port ids where names match so existing connections survive.
  const mapPorts = (lp: BlockDef['left'], old: BlockDef['left'], oldOther: BlockDef['left']) =>
    lp.map((p) => {
      const m = old.find((o) => o.name === p.name) ?? oldOther.find((o) => o.name === p.name);
      return { ...p, id: m ? m.id : p.id };
    });
  const next: BlockDef = {
    ...cloneDef(lib, defId),
    libraryId: lib.id,
    left: mapPorts(lib.left, pd.left, pd.right),
    right: mapPorts(lib.right, pd.right, pd.left),
  };
  const lost = saveProjectDef(next, `Update ${lib.manufacturer} ${lib.model} from library`);
  toast(
    `Updated "${lib.manufacturer} ${lib.model}" from library.` +
      (lost.length ? ` ${plural(lost.length, 'connection')} removed because the port no longer exists — see History for details.` : ''),
    lost.length ? 'warn' : 'info',
    lost.length ? 8000 : 3500,
  );
}

// ---------------------------------------------------------------------------------------------
// Library

export function setLibrary(lib: BlockDef[], persist = true) {
  setState({ library: lib });
  if (persist) void saveLibrary(lib);
}

export function upsertLibraryDef(def: BlockDef) {
  const lib = getState().library;
  const i = lib.findIndex((l) => l.id === def.id);
  setLibrary(i >= 0 ? lib.map((l) => (l.id === def.id ? def : l)) : [...lib, def]);
}

export function deleteLibraryDef(id: Id) {
  setLibrary(getState().library.filter((l) => l.id !== id));
}

/** Add a project definition to the library (e.g. after editing it in a project). */
export function projectDefToLibrary(defId: Id) {
  const s = getState();
  const pd = s.project.blockDefs[defId];
  if (!pd) return;
  const existing = s.library.find((l) => l.id === pd.libraryId);
  const libDef: BlockDef = { ...cloneDef(pd, existing ? existing.id : newId('bd')) };
  delete libDef.libraryId;
  upsertLibraryDef(libDef);
  updateProject((d) => {
    d.blockDefs[defId].libraryId = libDef.id;
  });
  toast(existing ? 'Library block updated.' : 'Added to library.');
}

// ---------------------------------------------------------------------------------------------
// Straightening lines by moving blocks

/**
 * Move objects so their lines run perfectly straight.
 * - Selected objects move to straighten their nearest-to-straight line to something unselected.
 * - With only lines selected, each line's input end (the "to" object) moves.
 */
export function straighten() {
  nextLabel('Straighten');
  // Lines between two blocks can only all be level if their rows are spaced the same: match scales first.
  const rescaled = matchScalesForStraightening();
  const s = getState();
  const page = currentPage(s);
  const sel = new Set(s.selection);
  const moves = new Map<string, number>();
  const selObjs = page.objects.filter((o) => sel.has(o.id));
  if (selObjs.length) {
    for (const o of selObjs) {
      let best: number | null = null;
      for (const c of page.connections) {
        const mineFrom = c.from.objId === o.id;
        const mineTo = c.to.objId === o.id;
        if (mineFrom === mineTo) continue;
        if (sel.has(mineFrom ? c.to.objId : c.from.objId)) continue;
        const d = straightenDelta(s.project, page, c);
        if (d === null || Math.abs(d) < 1e-6) continue;
        const myMove = mineTo ? -d : d;
        if (best === null || Math.abs(myMove) < Math.abs(best)) best = myMove;
      }
      if (best !== null) moves.set(o.id, best);
    }
  } else {
    for (const c of page.connections.filter((c) => sel.has(c.id))) {
      const d = straightenDelta(s.project, page, c);
      if (d === null || Math.abs(d) < 1e-6 || moves.has(c.to.objId)) continue;
      moves.set(c.to.objId, -d);
    }
  }
  if (!moves.size) {
    if (!rescaled) toast(selObjs.length || sel.size ? 'Nothing to straighten — the selected lines are already straight (or can\'t be).' : 'Select blocks or lines to straighten.', 'info');
    return;
  }
  updateProject((d) => {
    for (const o of pageDraft(d).objects) if (moves.has(o.id)) o.y += moves.get(o.id)!;
  }, !rescaled);
}

/**
 * For Straighten: a block that has two or more lines to the same other block, at a different
 * scale, takes that block's scale (top-left stays put). Returns how many blocks changed;
 * the change is recorded as the "Straighten" history step.
 */
function matchScalesForStraightening(): number {
  const s = getState();
  const page = currentPage(s);
  const sel = new Set(s.selection);
  const blocks = new Map(page.objects.filter((o): o is BlockObj => o.kind === 'block').map((o) => [o.id, o]));
  // Which block moves, relative to which: selected blocks against unselected; selected lines move their input end.
  const pairs = new Map<Id, Map<Id, number>>(); // mover → other → line count
  const add = (mover: Id, other: Id) => {
    if (!blocks.has(mover) || !blocks.has(other) || mover === other) return;
    const m = pairs.get(mover) ?? new Map<Id, number>();
    m.set(other, (m.get(other) ?? 0) + 1);
    pairs.set(mover, m);
  };
  const selObjs = page.objects.filter((o) => sel.has(o.id));
  for (const c of page.connections) {
    if (!isPortEndpoint(c.from) || !isPortEndpoint(c.to)) continue;
    if (selObjs.length) {
      if (sel.has(c.from.objId) && !sel.has(c.to.objId)) add(c.from.objId, c.to.objId);
      if (sel.has(c.to.objId) && !sel.has(c.from.objId)) add(c.to.objId, c.from.objId);
    } else if (sel.has(c.id)) add(c.to.objId, c.from.objId);
  }
  const scales = new Map<Id, number>();
  for (const [mover, others] of pairs) {
    const best = [...others.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1])[0];
    if (!best) continue;
    const target = blocks.get(best[0])!.scale;
    if (Math.abs(blocks.get(mover)!.scale - target) > 1e-6) scales.set(mover, target);
  }
  if (!scales.size) return 0;
  updateProject((d) => {
    for (const o of pageDraft(d).objects) if (o.kind === 'block' && scales.has(o.id)) o.scale = scales.get(o.id)!;
  });
  labelLast('Straighten (matched block scale so the rows line up)');
  toast(`${plural(scales.size, 'block')} rescaled to match the block ${scales.size === 1 ? 'it’s' : 'they’re'} wired to, so every row can line up.`, 'info', 5000);
  return scales.size;
}

/**
 * After drawing a line with a small jog, move one end so it's straight — but only an end that
 * has no other lines (so nothing else gets bent). Merged into the same undo step as the line.
 */
export function autoStraighten(connId: string, maxJog = 24) {
  const s = getState();
  const page = currentPage(s);
  const c = page.connections.find((x) => x.id === connId);
  if (!c) return;
  const d = straightenDelta(s.project, page, c);
  if (d === null || Math.abs(d) < 1e-6 || Math.abs(d) > maxJog) return;
  const lines = (objId: string) => page.connections.filter((x) => x.from.objId === objId || x.to.objId === objId).length;
  let id: string | null = null;
  let dy = 0;
  if (lines(c.to.objId) === 1) [id, dy] = [c.to.objId, -d];
  else if (lines(c.from.objId) === 1) [id, dy] = [c.from.objId, d];
  if (!id) return;
  // Never straighten by pushing it onto something else (e.g. a shape stacked under another that's
  // wired to the same row): then the line keeps its small jog.
  const me = page.objects.find((x) => x.id === id);
  if (!me) return;
  const b0 = objBounds(s.project, me);
  const b1 = { ...b0, y: b0.y + dy };
  const overlaps = (a: typeof b0, o: typeof b0) => a.x < o.x + o.w - 0.5 && o.x < a.x + a.w - 0.5 && a.y < o.y + o.h - 0.5 && o.y < a.y + a.h - 0.5;
  for (const o of page.objects) {
    if (o.id === id || o.kind === 'line' || o.kind === 'container' || o.kind === 'rack' || o.kind === 'rackunit') continue;
    const ob = objBounds(s.project, o);
    if (overlaps(b1, ob) && !overlaps(b0, ob)) return;
  }
  updateProject((dr) => {
    const o = pageDraft(dr).objects.find((x) => x.id === id);
    if (o) o.y += dy;
  }, false);
}

// ---------------------------------------------------------------------------------------------
// Snakes (bundles)

/** Why the selected lines can't be bundled, or null if they can. */
export function bundleProblem(project: Project, page: Page, connIds: Id[]): string | null {
  const conns = page.connections.filter((c) => connIds.includes(c.id));
  if (conns.length < 4) return 'A snake needs at least 4 lines.';
  if ((page.bundles ?? []).some((b) => b.connIds.some((id) => connIds.includes(id)))) return 'Some of those lines are already in a snake.';
  const objs = new Set(conns.flatMap((c) => [c.from.objId, c.to.objId]));
  if (objs.size !== 2) return 'All lines must run between the same two devices.';
  const sides = new Map<string, Set<string>>();
  const signals = new Set<string>();
  for (const c of conns) {
    for (const e of [c.from, c.to]) {
      // Shapes (e.g. owner-furnished equipment drawn as a rectangle) have no ports: anything goes.
      if (!isPortEndpoint(e)) continue;
      const info = portInfo(project, page, e);
      if (!info) return 'A line ends on a missing port.';
      if (!sides.has(e.objId)) sides.set(e.objId, new Set());
      sides.get(e.objId)!.add(info.side);
      signals.add((info.port.signal || '').toUpperCase());
    }
  }
  if (signals.size > 1) return `All lines must carry the same signal type (found ${[...signals].map((x) => x || 'none').join(', ')}).`;
  if ([...sides.values()].some((x) => x.size > 1)) return 'On each device the ports must be in the same column.';
  return null;
}

/**
 * Select the next / previous line (Shift+↓ / Shift+↑), e.g. to label lines one after another:
 * first the other lines leaving the same object, top to bottom, then all lines on the page.
 */
export function selectNextLine(dir: 1 | -1) {
  const s = getState();
  const page = currentPage(s);
  const routes = resolvePageRoutes(s.project, page);
  const cur = page.connections.find((c) => c.id === s.selection[0]);
  const at = (c: Connection) => routes.get(c.id)?.s ?? { x: 0, y: 0 };
  const order = (a: Connection, b: Connection) => at(a).y - at(b).y || at(a).x - at(b).x;
  const all = [...page.connections].sort(order);
  if (!all.length) return;
  if (!cur) {
    setState({ selection: [dir > 0 ? all[0].id : all[all.length - 1].id], selectedPorts: [] });
    return;
  }
  const same = all.filter((c) => c.from.objId === cur.from.objId);
  const i = same.indexOf(cur);
  let next = same[i + dir];
  if (!next) {
    const j = all.indexOf(cur);
    next = all[(j + dir + all.length) % all.length];
  }
  setState({ selection: [next.id], selectedPorts: [] });
}

export function bundleSelection() {
  const s = getState();
  const page = currentPage(s);
  const ids = page.connections.filter((c) => s.selection.includes(c.id)).map((c) => c.id);
  const problem = bundleProblem(s.project, page, ids);
  if (problem) {
    toast('Bundle: ' + problem, 'warn', 6000);
    return;
  }
  // Order the members as their ports appear on the first device.
  const first = page.connections.find((c) => c.id === ids[0])!;
  const objA = first.from.objId;
  const at = (c: Connection) => portInfo(s.project, page, c.from.objId === objA ? c.from : c.to)?.index ?? 0;
  const conns = page.connections.filter((c) => ids.includes(c.id)).sort((a, b) => at(a) - at(b));
  const b: Bundle = { id: newId('bn'), connIds: conns.map((c) => c.id), label: '', bends: null, style: { ...conns[0].style, width: Math.max(2, conns[0].style.width * 3) } };
  nextLabel(`Bundle ${plural(conns.length, 'line')} into a snake`, conns.map((c) => describeConnection(s.project, page, c)));
  updateProject((d) => void (pageDraft(d).bundles ??= []).push(b as Draft<Bundle>));
  setState({ selection: [b.id], selectedPorts: [] });
}

export function unbundle(bundleIds: Id[]) {
  const s = getState();
  const page = currentPage(s);
  const bs = (page.bundles ?? []).filter((b) => bundleIds.includes(b.id) || b.connIds.some((id) => bundleIds.includes(id)));
  if (!bs.length) return;
  nextLabel(bs.length === 1 ? 'Unbundle snake' : `Unbundle ${bs.length} snakes`);
  const gone = new Set(bs.map((b) => b.id));
  updateProject((d) => {
    const pg = pageDraft(d);
    pg.bundles = (pg.bundles ?? []).filter((b) => !gone.has(b.id));
  });
  setState({ selection: bs.flatMap((b) => b.connIds), selectedPorts: [] });
}

export function patchBundles(ids: Id[], patch: (b: Draft<Bundle>) => void, record = true) {
  defaultLabel('Change snake');
  const set = new Set(ids);
  updateProject((d) => {
    for (const b of pageDraft(d).bundles ?? []) if (set.has(b.id)) patch(b);
  }, record);
}

// ---------------------------------------------------------------------------------------------
// Equipment list

export const EQUIPMENT_HEAD = ['Qty', 'Manufacturer', 'Model', 'Friendly name', 'Page(s)', 'Rack', 'RU'];
export const EQUIPMENT_PARTS_HEAD = ['Qty', '', 'Racks and rack components', '', 'Page(s)', 'Rack(s)', ''];

/** The equipment list: one row per device (with its id), then racks / rack components tallied by type. */
export function equipmentList(project: Project): { rows: { deviceId: Id; cells: string[] }[]; parts: string[][] } {
  const rows = Object.values(project.devices).map((dev) => {
    const def = project.blockDefs[dev.defId];
    // Rack position, if mounted: rack tag/name and RU span.
    let rack = '';
    let ru = '';
    for (const pg of project.pages)
      for (const o of pg.objects) {
        if (o.kind !== 'rackunit' || o.deviceId !== dev.id || rack) continue;
        const r = pg.objects.find((x) => x.id === o.rackId);
        if (r?.kind !== 'rack') continue;
        const n = rackSpecOf(def).ru;
        rack = r.tag.trim() || r.name.trim() || 'Rack';
        ru = n > 1 ? `${o.u}-${o.u + n - 1}` : String(o.u);
      }
    return { deviceId: dev.id, cells: ['1', def?.manufacturer ?? '', def?.model ?? '', dev.name, devicePages(project, dev.id).map((i) => i + 1).join(', '), rack, ru] };
  });
  rows.sort((x, y) => {
    const [a, b] = [x.cells, y.cells];
    return a[1].localeCompare(b[1]) || a[2].localeCompare(b[2]) || a[3].localeCompare(b[3], undefined, { numeric: true });
  });
  // Racks and rack components (blank / brush / vent panels, drawers, shelves) are tallied by type and size for ordering.
  const tally = new Map<string, { qty: number; pages: Set<number>; racks: Set<string> }>();
  project.pages.forEach((pg, pi) => {
    for (const o of pg.objects) {
      let key: string | null = null;
      let rackName = '';
      if (o.kind === 'rack') {
        key = `Rack ${o.ru}U${o.frame === 'frame' ? ' (open frame / wall)' : ''}`;
        rackName = o.tag.trim() || o.name.trim();
      } else if (o.kind === 'rackunit' && o.accessory) {
        const sp = unitSpec(project, o);
        const w = sp.width === 'half' ? ', half width' : sp.width === 'third' ? ', third width' : '';
        key = `${ACCESSORY_NAMES[o.accessory]} ${sp.ru}U${w}`;
        const r = pg.objects.find((x) => x.id === o.rackId);
        rackName = r?.kind === 'rack' ? r.tag.trim() || r.name.trim() : '';
      }
      if (!key) continue;
      const t = tally.get(key) ?? { qty: 0, pages: new Set(), racks: new Set() };
      t.qty++;
      t.pages.add(pi + 1);
      if (rackName) t.racks.add(rackName);
      tally.set(key, t);
    }
  });
  const parts = [...tally.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
    .map(([k, t]) => [String(t.qty), '', k, '', [...t.pages].join(', '), [...t.racks].sort().join(', '), '']);
  return { rows, parts };
}

export function equipmentListCsv(project: Project): string {
  const { rows, parts } = equipmentList(project);
  const esc = (v: string) => (/[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
  const out = [EQUIPMENT_HEAD, ...rows.map((r) => r.cells)];
  if (parts.length) out.push([], EQUIPMENT_PARTS_HEAD, ...parts);
  return out.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

void rotOf;

// ---------------------------------------------------------------------------------------------
// Default text sizes (project-wide, with per-page overrides)

/**
 * Change the project's default text sizes (`pageId` null) or one page's overrides (a size of
 * null = back to the project's). Line labels follow at once. Blocks on the affected pages are
 * rescaled so their text matches the new block size (each keeps its own % relative to it), and
 * tags / open ends sitting level at their ports follow. New text uses the new text size.
 */
export function setTextSizes(pageId: Id | null, patch: Partial<Record<keyof TextSizes, number | null>>) {
  const s = getState();
  const before = s.project;
  const k = (pg: Page, p: Project) => baseBlockScale(p, pg);
  nextLabel(pageId ? 'Page text sizes' : 'Project text sizes');
  updateProject((d) => {
    if (pageId) {
      const pg = d.pages.find((p) => p.id === pageId);
      if (!pg) return;
      const ts: Partial<TextSizes> = { ...pg.textSizes };
      for (const [key, v] of Object.entries(patch) as [keyof TextSizes, number | null][]) {
        if (v === null) delete ts[key];
        else ts[key] = v;
      }
      pg.textSizes = Object.keys(ts).length ? ts : undefined;
      if (!pg.textSizes) delete pg.textSizes;
    } else {
      const ts = projectTextSizes(d as Project);
      for (const [key, v] of Object.entries(patch) as [keyof TextSizes, number | null][]) if (v !== null) ts[key] = v;
      d.textSizes = ts;
    }
    for (let i = 0; i < d.pages.length; i++) {
      const oldPg = before.pages.find((p) => p.id === d.pages[i].id);
      if (!oldPg) continue;
      const f = k(d.pages[i] as Page, d as Project) / k(oldPg, before);
      if (Math.abs(f - 1) < 1e-9) continue;
      rescaleBlocks(before, oldPg, d.pages[i], f);
    }
  });
}

function rescaleBlocks(project: Project, oldPg: Page, pg: Draft<Page>, f: number) {
  const blocks = new Map<Id, BlockObj>();
  for (const o of oldPg.objects) if (o.kind === 'block') blocks.set(o.id, o);
  for (const o of pg.objects) if (o.kind === 'block') o.scale = Math.round(o.scale * f * 10000) / 10000;
  // Tags and open ends level with a port of a rescaled block: re-fit to the row and keep their place.
  for (const c of oldPg.connections) {
    for (const [a, b] of [
      [c.from, c.to],
      [c.to, c.from],
    ] as const) {
      if (!isPortEndpoint(a) || isPortEndpoint(b) || !('fx' in b)) continue;
      const blk = blocks.get(a.objId);
      const tag0 = oldPg.objects.find((o) => o.id === b.objId);
      if (!blk || tag0?.kind !== 'tag') continue;
      const a0 = portAnchor(project, blk, a.portId);
      if (!a0) continue;
      const sz0 = tagSize(project, tag0);
      if (Math.abs(tag0.y + sz0.h / 2 - a0.y) > 0.5) continue;
      const newBlk = pg.objects.find((o) => o.id === blk.id) as BlockObj;
      const a1 = portAnchor(project, { ...blk, scale: newBlk.scale }, a.portId);
      const tag = pg.objects.find((o) => o.id === tag0.id) as Draft<TagObj>;
      if (!a1 || !tag) continue;
      const fit0 = tagRowFit(blk.scale);
      if (tag0.height !== undefined && Math.abs(tag0.height - fit0.height) < 0.01) Object.assign(tag, tagRowFit(newBlk.scale));
      const sz1 = tagSize(project, tag as TagObj);
      const off = tag0.x + b.fx * sz0.w - a0.x;
      tag.x = a1.x + off * f - b.fx * sz1.w;
      tag.y = a1.y - sz1.h / 2;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Loose ends with the same label: the two halves of one cable

export interface LooseHalf {
  pageId: Id;
  connId: Id;
  tagId: Id;
  /** The port the line starts from. */
  blockId: Id;
  deviceId: Id;
  portId: Id;
}

/** A line from a block port to an open end or a tag that points nowhere yet. */
function looseHalf(page: Page, c: Connection): LooseHalf | null {
  for (const [a, b] of [
    [c.from, c.to],
    [c.to, c.from],
  ] as const) {
    if (!isPortEndpoint(a) || isPortEndpoint(b)) continue;
    const tag = page.objects.find((o) => o.id === b.objId);
    const blk = page.objects.find((o) => o.id === a.objId);
    if (tag?.kind !== 'tag' || (!tag.open && tag.target) || blk?.kind !== 'block') continue;
    return { pageId: page.id, connId: c.id, tagId: tag.id, blockId: blk.id, deviceId: blk.deviceId, portId: a.portId };
  }
  return null;
}

const normLabel = (l: string) => l.trim().toUpperCase();

/** The other loose line in the project with the same label as this loose line (only if exactly one). */
export function looseLabelMatch(connId: Id): [LooseHalf, LooseHalf] | null {
  const p = getState().project;
  let mine: LooseHalf | null = null;
  let label = '';
  for (const pg of p.pages) {
    const c = pg.connections.find((x) => x.id === connId);
    if (c) {
      mine = looseHalf(pg, c);
      label = normLabel(c.label);
    }
  }
  if (!mine || !label) return null;
  const others: LooseHalf[] = [];
  for (const pg of p.pages)
    for (const c of pg.connections) {
      if (c.id === connId || normLabel(c.label) !== label) continue;
      const h = looseHalf(pg, c);
      if (h && !(h.deviceId === mine.deviceId && h.portId === mine.portId)) others.push(h);
    }
  return others.length === 1 ? [mine, others[0]] : null;
}

/** After a loose line gets its label: if another loose line has the same label, offer to link them. */
export function offerLooseLink(connId: Id) {
  const m = looseLabelMatch(connId);
  if (!m) return;
  const p = getState().project;
  const [a, b] = m;
  const pi = p.pages.findIndex((pg) => pg.id === b.pageId);
  const devB = p.devices[b.deviceId];
  const portB = findPort(p.blockDefs[devB?.defId ?? ""]!, b.portId)?.port.name ?? "";
  const label = p.pages.flatMap((pg) => pg.connections).find((c) => c.id === a.connId)?.label ?? '';
  const where = b.pageId === a.pageId ? 'on this page' : `on page ${pi + 1}`;
  toast(`"${label}" is also a loose end at ${devB?.name || p.blockDefs[devB?.defId ?? '']?.model || 'a device'} ${portB} ${where}. Link the two ends with reference tags?`, 'info', 12000, {
    label: 'Link with tags',
    run: () => linkLooseEnds(a, b),
  });
}

/** Turn both loose ends into reference tags pointing at each other's port, paired. One undo step. */
export function linkLooseEnds(a: LooseHalf, b: LooseHalf) {
  const p0 = getState().project;
  const label = p0.pages.flatMap((pg) => pg.connections).find((c) => c.id === a.connId)?.label ?? '';
  nextLabel(`Link "${label}" ends with reference tags`);
  updateProject((d) => {
    for (const [me, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const pg = d.pages.find((x) => x.id === me.pageId);
      const t = pg?.objects.find((o) => o.id === me.tagId);
      const c = pg?.connections.find((x) => x.id === me.connId);
      if (!pg || t?.kind !== 'tag' || !c) continue;
      const end = c.from.objId === t.id ? c.from : c.to;
      const w0 = tagSize(d as Project, t as TagObj).w;
      if (t.open) {
        t.open = undefined;
        t.border = { color: '#000000', width: 0.75, dash: 'solid' };
      }
      t.target = { deviceId: other.deviceId, portId: other.portId };
      t.auto = undefined;
      t.pairId = other.tagId;
      // A tag attached on its right side grows to the left (the line end stays put).
      if (!isPortEndpoint(end) && 'fx' in end && end.fx === 1) t.x -= tagSize(d as Project, t as TagObj).w - w0;
    }
  });
  toast('Linked: each end now has a reference tag to the other.');
}

// ---------------------------------------------------------------------------------------------
// Cable list

/** List a cable the other way round (To ↔ From) in the cable list; the drawing doesn't change. */
export function reverseCables(rows: { conns: { pageId: Id; connId: Id }[]; reversed: boolean; label: string }[]) {
  if (!rows.length) return;
  nextLabel(rows.length === 1 ? `Reverse cable ${rows[0].label || ''} in the cable list`.replace(/\s+/g, ' ') : `Reverse ${rows.length} cables in the cable list`);
  updateProject((d) => {
    for (const r of rows)
      for (const k of r.conns) {
        const c = d.pages.find((p) => p.id === k.pageId)?.connections.find((x) => x.id === k.connId);
        if (c) c.listReversed = !r.reversed || undefined;
      }
  });
}

// ---------------------------------------------------------------------------------------------
// Loose ends list: tags / open ends whose connection isn't complete yet

export interface LooseEntry {
  kind: 'open' | 'unlinked' | 'nopartner';
  pageId: Id;
  pageIdx: number;
  tagId: Id;
  connId: Id | null;
  label: string;
  /** Where the line starts: device and port names. */
  device: string;
  port: string;
  /** For open / unlinked ends: what's needed to link it with another loose end. */
  half: LooseHalf | null;
}

/**
 * Every loose end in the project: lines from a port to an open end, to a tag that points nowhere
 * yet, or to a tag pointing at a port where no matching tag is drawn. In page order.
 */
export function looseEndList(project: Project): LooseEntry[] {
  const out: LooseEntry[] = [];
  project.pages.forEach((pg, pageIdx) => {
    for (const t of pg.objects) {
      if (t.kind !== 'tag') continue;
      const c = pg.connections.find((x) => x.from.objId === t.id || x.to.objId === t.id) ?? null;
      const far = c && (c.from.objId === t.id ? c.to : c.from);
      const blk = far && pg.objects.find((o) => o.id === far.objId);
      const portName = (() => {
        if (blk?.kind !== 'block' || !far || !isPortEndpoint(far)) return '';
        const def = blockFor(project, blk).def;
        return (def && findPort(def, far.portId)?.port.name) ?? '';
      })();
      const device = blk?.kind === 'block' ? project.devices[blk.deviceId]?.name || blockFor(project, blk).def?.model || '' : blk ? describeObject(project, blk) : '';
      let kind: LooseEntry['kind'] | null = null;
      if (t.open) kind = 'open';
      else if (!t.target) kind = 'unlinked';
      else if (t.target.portId && !t.pairId && blk?.kind === 'block') kind = 'nopartner';
      if (!kind) continue;
      out.push({ kind, pageId: pg.id, pageIdx, tagId: t.id, connId: c?.id ?? null, label: c?.label ?? '', device, port: portName, half: c ? looseHalf(pg, c) : null });
    }
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// View mode

/** Lines on a page that end at a port of a block. */
export function linesAtPort(page: Page, objId: Id, portId: Id): Connection[] {
  return page.connections.filter((c) => [c.from, c.to].some((e) => isPortEndpoint(e) && e.objId === objId && e.portId === portId));
}

/**
 * View mode, double-clicking a tag: go to its device's page and highlight the port it points to and
 * the line there (the one to the matching tag if there is one), brought into view.
 */
export function followTag(tag: TagObj) {
  const p = getState().project;
  if (tag.open) {
    toast('This is an open end: where the cable goes isn’t known yet.', 'info');
    return;
  }
  const pi = tagTargetPage(p, tag);
  if (!tag.target || pi < 0) {
    toast('This tag doesn’t point to a device yet.', 'warn');
    return;
  }
  const pg = p.pages[pi];
  const inst = pg.objects.find((o): o is BlockObj => o.kind === 'block' && o.deviceId === tag.target!.deviceId);
  let sel: Id[] = inst ? [inst.id] : [];
  let ports: PortRef[] = [];
  if (inst && tag.target.portId) {
    const lines = linesAtPort(pg, inst.id, tag.target.portId);
    const back = lines.filter((c) => {
      const far = pg.objects.find((o) => o.id === (c.from.objId === inst.id ? c.to.objId : c.from.objId));
      return far?.kind === 'tag' && (far.id === tag.pairId || far.pairId === tag.id);
    });
    if (lines.length) sel = (back.length ? back : lines).map((c) => c.id);
    ports = [{ objId: inst.id, portId: tag.target.portId }];
  }
  setState({ pageId: pg.id, selection: sel, selectedPorts: ports });
  if (sel[0]) window.setTimeout(() => window.dispatchEvent(new CustomEvent('schema:reveal', { detail: sel[0] })), 80);
}

/**
 * Flip a paired reference tag's TO / FROM: the cable is read the other way round — both tags
 * swap their word and the cable list lists it reversed (same as ⇄ there). Returns false for a tag
 * with no partner (its own direction is flipped instead, by the caller).
 */
export function flipTagPair(tagId: Id): boolean {
  const p = getState().project;
  const pg = p.pages.find((x) => x.objects.some((o) => o.id === tagId));
  const tag = pg?.objects.find((o) => o.id === tagId);
  if (!pg || tag?.kind !== 'tag') return false;
  const partner = tagPartner(p, tag);
  if (!partner || partner.open) return false;
  const ppg = p.pages.find((x) => x.objects.some((o) => o.id === partner.id))!;
  const on = (page: Page, id: Id) => page.connections.find((c) => c.from.objId === id || c.to.objId === id);
  const a = on(pg, tag.id);
  const b = on(ppg, partner.id);
  if (!a) return false;
  const rev = !a.listReversed;
  nextLabel(`Flip TO / FROM${a.label ? ' of ' + a.label : ''}`);
  updateProject((d) => {
    for (const [pid, cid] of [[pg.id, a.id], ...(b ? [[ppg.id, b.id]] : [])]) {
      const c = d.pages.find((x) => x.id === pid)?.connections.find((x) => x.id === cid);
      if (c) c.listReversed = rev || undefined;
    }
  });
  return true;
}

/**
 * Rows of blocks a rectangle / text box is wired to on its left or right side: the port anchors
 * (page y) and the block's row height. Null when it isn't connected to a block port that way.
 */
export function shapeRowFit(project: Project, page: Page, id: Id): { h: number; y: number } | null {
  const o = page.objects.find((x) => x.id === id);
  if (!o || (o.kind !== 'rect' && o.kind !== 'text')) return null;
  const hits: { y: number; rowH: number; fy: number; blockId: Id }[] = [];
  for (const c of page.connections) {
    const mine = c.from.objId === id ? c.from : c.to.objId === id ? c.to : null;
    if (!mine || isPortEndpoint(mine) || (mine.fx !== 0 && mine.fx !== 1)) continue;
    const other = mine === c.from ? c.to : c.from;
    const b = page.objects.find((x) => x.id === other.objId);
    if (b?.kind !== 'block' || !isPortEndpoint(other)) continue;
    const a = resolveEndpoint(project, page, other);
    if (a) hits.push({ y: a.y, rowH: BLK.rowH * b.scale, fy: mine.fy, blockId: b.id });
  }
  if (!hits.length) return null;
  // One block: the first one found (lines to several blocks would ask for different rows).
  const same = hits.filter((h) => h.blockId === hits[0].blockId);
  const rowH = same[0].rowH;
  const box = o as { y: number; h: number };
  if (same.length === 1) {
    // One row tall. Its line keeps arriving where it does now (no jump across the page) — unless
    // that's within a row of the port, then it lines up with the row so the line runs straight.
    const at = box.y + same[0].fy * box.h;
    const y = Math.abs(at - same[0].y) <= rowH ? same[0].y : at;
    return { h: rowH, y: y - same[0].fy * rowH };
  }
  // Several rows of the same block: from the top of the first row to the bottom of the last —
  // lined up with them when close, otherwise that height around the shape's current middle.
  const top = Math.min(...same.map((h) => h.y)) - rowH / 2;
  const bottom = Math.max(...same.map((h) => h.y)) + rowH / 2;
  const mid = box.y + box.h / 2;
  const h = bottom - top;
  return Math.abs(mid - (top + bottom) / 2) <= rowH ? { h, y: top } : { h, y: mid - h / 2 };
}

/** Size a rectangle / text box to the block row(s) it's wired to and line it up with them. */
export function fitShapeToRows(id: Id) {
  const s = getState();
  const fit = shapeRowFit(s.project, currentPage(s), id);
  if (!fit) return;
  nextLabel('Match row height');
  patchObjects([id], (t) => {
    if (t.kind !== 'rect' && t.kind !== 'text') return;
    t.y = Math.round(fit.y * 100) / 100;
    t.h = Math.round(fit.h * 100) / 100;
  });
}
