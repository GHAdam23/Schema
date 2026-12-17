// Project notes / punch list: short notes that remember what on which page they're about.
import type { Id, Note, NoteRef, Page, Project } from '../model/types';
import { objBounds } from '../model/geom';
import { newId } from '../model/ids';
import { blockFor, findPort, portAnchor } from '../model/blockGeometry';
import { currentPage, getState, nextLabel, setState, updateProject } from './store';
import { describeConnection, describeObject } from './actions';

/** What's selected on the current page, as note references (the page itself when nothing is). */
export function selectionRefs(): NoteRef[] {
  const s = getState();
  const pg = currentPage(s);
  const refs: NoteRef[] = s.selectedPorts.map((p) => ({ pageId: pg.id, id: p.objId, portId: p.portId }));
  for (const id of s.selection) {
    if (refs.some((r) => r.id === id)) continue;
    if (pg.objects.some((o) => o.id === id) || pg.connections.some((c) => c.id === id) || (pg.bundles ?? []).some((b) => b.id === id)) refs.push({ pageId: pg.id, id });
  }
  return refs.length ? refs : [{ pageId: pg.id }];
}

/** Open the note popup for the selection. */
export function startNote() {
  setState({ modal: { kind: 'addNote', refs: selectionRefs() } });
}

/** A reference in words, with its page number; `missing` when the thing (or page) has gone. */
export function refText(project: Project, r: NoteRef): { page: number; text: string; missing: boolean } {
  const pi = project.pages.findIndex((p) => p.id === r.pageId);
  const pg = project.pages[pi];
  if (!pg) return { page: 0, text: 'deleted page', missing: true };
  if (!r.id) return { page: pi + 1, text: `page “${pg.name}”`, missing: false };
  const o = pg.objects.find((x) => x.id === r.id);
  if (o) {
    if (r.portId && o.kind === 'block') {
      const { dev, def } = blockFor(project, o);
      const port = def ? findPort(def, r.portId)?.port : undefined;
      if (!port) return { page: pi + 1, text: `${dev?.name ?? 'block'} — deleted port`, missing: true };
      return { page: pi + 1, text: `${dev?.name || def?.model || 'block'} ${port.name || 'port'}`.trim(), missing: false };
    }
    return { page: pi + 1, text: describeObject(project, o), missing: false };
  }
  const c = pg.connections.find((x) => x.id === r.id);
  if (c) return { page: pi + 1, text: c.label ? `line ${c.label}` : `line ${describeConnection(project, pg, c)}`, missing: false };
  const b = (pg.bundles ?? []).find((x) => x.id === r.id);
  if (b) return { page: pi + 1, text: `snake ${b.label ?? ''}`.trim(), missing: false };
  return { page: pi + 1, text: 'deleted item', missing: true };
}

/** Go to what a note is about: its page, selected and in view. */
export function revealRef(r: NoteRef) {
  const project = getState().project;
  if (!project.pages.some((p) => p.id === r.pageId)) return;
  if (!r.id) {
    setState({ pageId: r.pageId, selection: [], selectedPorts: [] });
    return;
  }
  setState({ pageId: r.pageId, selection: [r.id], selectedPorts: r.portId ? [{ objId: r.id, portId: r.portId }] : [] });
  window.setTimeout(() => window.dispatchEvent(new CustomEvent('schema:reveal', { detail: r.id })), 60);
}

/** Done notes sit at the bottom, in the order they were ticked. */
function settle(notes: Note[]): Note[] {
  return [...notes.filter((n) => !n.done), ...notes.filter((n) => n.done)];
}

export function addNote(text: string, refs: NoteRef[]) {
  const t = text.trim();
  if (!t) return;
  nextLabel('Add note');
  const n: Note = { id: newId('nt'), text: t, refs, created: new Date().toISOString() };
  updateProject((d) => void (d.notes = settle([...((d.notes as Note[]) ?? []), n])));
  window.dispatchEvent(new CustomEvent('schema:notes', { detail: 'open' }));
}

export function editNote(id: Id, text: string) {
  const cur = getState().project.notes?.find((n) => n.id === id);
  if (!cur || cur.text === text) return;
  nextLabel('Edit note');
  updateProject((d) => {
    const n = d.notes?.find((x) => x.id === id);
    if (n) n.text = text;
  });
}

export function setNoteDone(id: Id, done: boolean) {
  nextLabel(done ? 'Tick note' : 'Untick note');
  updateProject((d) => {
    const list = (d.notes as Note[]) ?? [];
    const n = list.find((x) => x.id === id);
    if (!n) return;
    // Ticked: to the very bottom. Unticked: to the end of the open notes.
    const rest = list.filter((x) => x.id !== id);
    const m = { ...n, done: done || undefined };
    if (!done) delete m.done;
    d.notes = done ? [...rest, m] : settle([...rest.filter((x) => !x.done), m, ...rest.filter((x) => x.done)]);
  });
}

export function deleteNote(id: Id) {
  nextLabel('Delete note');
  updateProject((d) => void (d.notes = ((d.notes as Note[]) ?? []).filter((n) => n.id !== id)));
}

/** Move a note to another place in the list (open notes stay above done ones). */
export function moveNote(from: number, to: number) {
  const list = getState().project.notes ?? [];
  if (from === to || !list[from] || to < 0 || to >= list.length) return;
  nextLabel('Reorder notes');
  updateProject((d) => {
    const l = [...((d.notes as Note[]) ?? [])];
    const [n] = l.splice(from, 1);
    l.splice(to, 0, n);
    d.notes = settle(l);
  });
}

/** Plain-text punch list (for the clipboard). */
export function notesText(project: Project, notes: Note[]): string {
  return notes
    .map((n) => {
      const refs = n.refs.map((r) => {
        const t = refText(project, r);
        return `p.${t.page} ${t.text}`;
      });
      return `${n.done ? '[x]' : '[ ]'} ${n.text}${refs.length ? `  (${refs.join('; ')})` : ''}`;
    })
    .join('\n');
}

/**
 * Where note markers go on a page: one per noted thing (open notes only) — a block's or shape's
 * top-right corner, a port's row end, the middle of a line's longest run.
 */
export function noteMarkers(project: Project, page: Page, routes: Map<Id, { pts: { x: number; y: number }[] }>): { key: string; x: number; y: number; noteIds: Id[] }[] {
  const out = new Map<string, { key: string; x: number; y: number; noteIds: Id[] }>();
  for (const n of project.notes ?? []) {
    if (n.done) continue;
    for (const r of n.refs) {
      if (r.pageId !== page.id || !r.id) continue;
      const key = r.id + (r.portId ? ':' + r.portId : '');
      const have = out.get(key);
      if (have) {
        if (!have.noteIds.includes(n.id)) have.noteIds.push(n.id);
        continue;
      }
      let at: { x: number; y: number } | null = null;
      const o = page.objects.find((x) => x.id === r.id);
      if (o && r.portId && o.kind === 'block') {
        const a = portAnchor(project, o, r.portId);
        // Just inside the row, at its outer end (clear of the line leaving it).
        if (a) at = { x: a.x - a.dir[0] * 4 * o.scale, y: a.y - 3.2 * o.scale };
      } else if (o) {
        const b = objBounds(project, o);
        at = { x: b.x + b.w, y: b.y };
      } else {
        const rt = routes.get(r.id);
        if (rt && rt.pts.length > 1) {
          let best = 0;
          let len = -1;
          for (let i = 0; i < rt.pts.length - 1; i++) {
            const l = Math.hypot(rt.pts[i + 1].x - rt.pts[i].x, rt.pts[i + 1].y - rt.pts[i].y);
            if (l > len) [len, best] = [l, i];
          }
          // A quarter along (the label sits in the middle), just beside the line.
          const [p, q] = [rt.pts[best], rt.pts[best + 1]];
          const horiz = Math.abs(q.y - p.y) < Math.abs(q.x - p.x);
          at = { x: p.x + (q.x - p.x) * 0.25 + (horiz ? 0 : 6), y: p.y + (q.y - p.y) * 0.25 - (horiz ? 6 : 0) };
        }
      }
      if (at) out.set(key, { key, ...at, noteIds: [n.id] });
    }
  }
  return [...out.values()];
}
