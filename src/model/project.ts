import { DEFAULT_TEXT_SIZES } from './textSizes';
import type { BlockDef, Page, PageSizeId, PortDef, Project } from './types';
import type { Prefs } from '../state/prefs';
import { newId } from './ids';

export function newPage(name: string, size: PageSizeId): Page {
  return { id: newId('pg'), name, size, objects: [], connections: [], bundles: [] };
}

export function newProject(prefs: Prefs): Project {
  const now = new Date().toISOString();
  const assets: Project['assets'] = {};
  let logoAssetId: string | null = null;
  if (prefs.logo) {
    logoAssetId = newId('as');
    assets[logoAssetId] = prefs.logo;
  }
  return {
    version: 1,
    info: {
      name: 'Untitled Project',
      address: '',
      designerName: prefs.designerName,
      copyright: prefs.copyright,
      phone: prefs.phone,
      email: prefs.email,
      logoAssetId,
      created: now,
      modified: now,
      revision: '0',
    },
    pages: [newPage('Page 1', prefs.defaultPageSize)],
    signalTypes: [...prefs.signalTypes],
    devices: {},
    blockDefs: {},
    assets,
    textSizes: { ...DEFAULT_TEXT_SIZES },
  };
}

export function emptyBlockDef(): BlockDef {
  return { id: newId('bd'), manufacturer: '', model: '', left: [], right: [] };
}

/**
 * Patch panel ports from its grid: rows × cols numbered ports, each a pair left[i] / right[i] (same
 * name, signal and connector) so a line can attach on either side. Existing port ids and names are
 * kept by position; new ports are named by number.
 */
export function makePanelPorts(def: BlockDef, rows: number, cols: number, signal: string, connector: string): BlockDef {
  rows = Math.max(1, Math.round(rows) || 1);
  cols = Math.max(1, Math.round(cols) || 1);
  const n = Math.min(512, rows * cols);
  const left: PortDef[] = [];
  const right: PortDef[] = [];
  for (let i = 0; i < n; i++) {
    const name = def.left[i]?.name || String(i + 1);
    left.push({ id: def.left[i]?.id ?? newId('pt'), name, signal, connector, dir: 'IN' });
    right.push({ id: def.right[i]?.id ?? newId('pt'), name, signal, connector, dir: 'OUT' });
  }
  return { ...def, panel: { rows, cols }, left, right };
}

/** Deep copy a block definition with a new id (port ids are kept, so connections survive updates). */
export function cloneDef(def: BlockDef, id = newId('bd')): BlockDef {
  return { ...def, id, left: def.left.map((p) => ({ ...p })), right: def.right.map((p) => ({ ...p })) };
}

/** Basic validation / migration of a loaded project. */
export function normalizeProject(p: Project): Project {
  if (!p || !Array.isArray(p.pages) || p.pages.length === 0) throw new Error('Not a valid Schema project');
  p.devices ??= {};
  p.blockDefs ??= {};
  p.assets ??= {};
  for (const d of Object.values(p.blockDefs)) normalizeDirs(d);
  for (const pg of p.pages) {
    pg.objects ??= [];
    for (const o of pg.objects) {
      // Older files: rectangles had no text, text boxes had no vertical alignment.
      if (o.kind === 'rect' || o.kind === 'text' || o.kind === 'ellipse' || o.kind === 'container' || o.kind === 'callout') {
        o.text ??= '';
        o.fontSize ??= 9;
        o.bold ??= false;
        o.align ??= 'center';
        o.color ??= '#000000';
        o.valign ??= o.kind === 'rect' ? 'middle' : 'top';
      }
    }
    pg.connections ??= [];
    pg.bundles ??= [];
    // Drop bundle members that no longer exist.
    const ids = new Set(pg.connections.map((c) => c.id));
    pg.bundles = pg.bundles.map((b) => ({ ...b, connIds: b.connIds.filter((id) => ids.has(id)) })).filter((b) => b.connIds.length >= 2);
  }
  return p;
}

/** A port's direction is defined by its column (left = IN, right = OUT). */
export function normalizeDirs(d: BlockDef): BlockDef {
  for (const p of d.left) p.dir = 'IN';
  for (const p of d.right) p.dir = 'OUT';
  return d;
}

/** Same block as far as a drawing is concerned: make / model, ports (name, signal, connector) and rack size. */
export function sameDef(a: BlockDef, b: BlockDef) {
  const ports = (d: BlockDef) => JSON.stringify([d.left, d.right].map((col) => col.map((p) => [p.name, p.signal, p.connector])));
  const rack = (d: BlockDef) => JSON.stringify(d.rack ? [d.rack.ru, d.rack.width ?? 'full', d.rack.depth ?? 0] : null);
  return a.manufacturer === b.manufacturer && a.model === b.model && ports(a) === ports(b) && rack(a) === rack(b);
}

/**
 * The project's copies of a library block (by library id, or else by make / model) that devices
 * use and that differ from it.
 */
export function projectCopiesOf(project: Project, lib: BlockDef, alsoNamed?: { manufacturer: string; model: string }): BlockDef[] {
  const used = new Set(Object.values(project.devices).map((d) => d.defId));
  return Object.values(project.blockDefs).filter(
    (pd) =>
      used.has(pd.id) &&
      (pd.libraryId === lib.id ||
        (!pd.libraryId && [lib, alsoNamed].some((n) => n && n.manufacturer === pd.manufacturer && n.model === pd.model))) &&
      !sameDef(lib, pd),
  );
}
