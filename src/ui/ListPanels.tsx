// Phase 4: library-push prompt, cable list view (check / reverse before export), loose ends list.
import { useEffect, useMemo, useState } from 'react';
import { getState, setState, useStore } from '../state/store';
import { Modal } from './Dialogs';
import { cableList, type CableRow } from '../model/cableList';
import { exportCableListCmd, exportEquipmentListCmd } from '../state/fileOps';
import { EQUIPMENT_HEAD, EQUIPMENT_PARTS_HEAD, equipmentList, addTagPartner, linkLooseEnds, looseEndList, plural, reverseCables, updateFromLibrary, type LooseEntry } from '../state/actions';
import { devicePages } from '../model/tags';

const close = () => setState({ modal: null });

/** Go to a line (or an object) on its page, select it and bring it into view. */
export function revealOnPage(pageId: string, id: string) {
  setState({ pageId, selection: [id], selectedPorts: [] });
  window.setTimeout(() => window.dispatchEvent(new CustomEvent('schema:reveal', { detail: id })), 60);
}

// ---------------------------------------------------------------------------------------------
// A library block the project uses was edited

export function LibraryPushDialog({ libId, defIds }: { libId: string; defIds: string[] }) {
  const project = useStore((s) => s.project);
  const lib = useStore((s) => s.library.find((l) => l.id === libId));
  const devices = Object.values(project.devices).filter((d) => defIds.includes(d.defId));
  const update = () => {
    close();
    for (const id of defIds) updateFromLibrary(id, libId);
  };
  if (!lib) return null;
  const pages = [...new Set(devices.flatMap((d) => devicePages(project, d.id)))].sort((a, b) => a - b);
  return (
    <Modal
      title="Update this block in the project too?"
      buttons={
        <>
          <div className="spacer" />
          <button onClick={close}>Keep the project as it is</button>
          <button className="primary" autoFocus onClick={update}>
            Update {plural(devices.length, 'device')} in the project
          </button>
        </>
      }
    >
      <div className="form">
        <div>
          <b>
            {lib.manufacturer} {lib.model}
          </b>{' '}
          is used in the open project by {plural(devices.length, 'device')} (page{pages.length === 1 ? '' : 's'} {pages.map((i) => i + 1).join(', ')}):
        </div>
        <div className="muted">{devices.map((d) => d.name || '(unnamed)').join(', ')}</div>
        <div className="muted small">
          Updating gives those devices the edited ports and size. Lines stay on ports with the same name; lines to ports that no longer exist are removed (listed in History, and Undo brings them back). Blocks with
          their own port list (“Edit ports — this instance”) aren't changed. If you keep the project as it is, the block properties offer “Use library version” later.
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------
// Cable list: check it (and turn cables round) before exporting

export function CableListDialog() {
  const project = useStore((s) => s.project);
  const rows = useMemo(() => cableList(project), [project]);
  const [q, setQ] = useState('');
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const text = (r: CableRow) => [r.label, r.signal, r.from.device, r.from.port, r.from.connector, r.to.device, r.to.port, r.to.connector].join(' ').toLowerCase();
  const shown = rows.filter((r) => terms.every((t) => text(r).includes(t)));
  const go = (r: CableRow) => {
    close();
    revealOnPage(r.conns[0].pageId, r.conns[0].connId);
  };
  return (
    <Modal
      wide
      title={`Cable list — ${plural(rows.length, 'cable')}`}
      buttons={
        <>
          <span className="muted small">Each cable is listed once, even when it's drawn across pages (tags) or on several pages. ⇄ lists it the other way round (the drawing doesn't change).</span>
          <div className="spacer" />
          <button onClick={close}>Close</button>
          <button className="primary" disabled={!rows.length} onClick={() => void exportCableListCmd()}>
            Export CSV…
          </button>
        </>
      }
    >
      <input autoFocus className="search" placeholder="Filter by label, device, port, signal…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="cable-table-wrap">
        <table className="cable-table">
          <thead>
            <tr>
              <th>Label</th>
              <th>Signal</th>
              <th>From</th>
              <th>From port</th>
              <th />
              <th>To</th>
              <th>To port</th>
              <th>Page(s)</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={r.conns[0].connId + i} onClick={() => go(r)} title="Go to this cable">
                <td>
                  <b>{r.label || <span className="muted">—</span>}</b>
                </td>
                <td>{r.signal}</td>
                <td>{r.from.device}</td>
                <td>
                  {r.from.port}
                  {r.from.connector && <span className="muted"> · {r.from.connector}</span>}
                </td>
                <td>
                  <button
                    className={'rev-btn' + (r.reversed ? ' on' : '')}
                    title={r.reversed ? 'Listed the other way round — click to list it as drawn' : 'Reverse: list this cable To → From'}
                    onClick={(e) => {
                      e.stopPropagation();
                      reverseCables([r]);
                    }}
                  >
                    ⇄
                  </button>
                </td>
                <td>{r.to.device}</td>
                <td>
                  {r.to.port}
                  {r.to.connector && <span className="muted"> · {r.to.connector}</span>}
                </td>
                <td>{r.pages.join(', ')}</td>
              </tr>
            ))}
            {!shown.length && (
              <tr>
                <td colSpan={8} className="empty">
                  {rows.length ? 'No cable matches.' : 'No lines in this project yet.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------
// Loose ends: tags and open ends whose connection isn't complete yet

const KIND_TEXT: Record<LooseEntry['kind'], string> = {
  open: 'open end',
  unlinked: 'tag — no destination',
  nopartner: 'tag — no matching tag at the far end',
};

const normLabel = (l: string) => l.trim().toUpperCase();

export function LooseEndsPanel({ onClose }: { onClose: () => void }) {
  const project = useStore((s) => s.project);
  const pageId = useStore((s) => s.pageId);
  const selection = useStore((s) => s.selection);
  const mode = useStore((s) => s.mode);
  const list = useMemo(() => looseEndList(project), [project]);
  // Labels shared by two or more loose ends: probably the two halves of one cable.
  const groups = useMemo(() => {
    const m = new Map<string, LooseEntry[]>();
    for (const e of list) if (e.label.trim()) m.set(normLabel(e.label), [...(m.get(normLabel(e.label)) ?? []), e]);
    return m;
  }, [list]);
  const shared = [...groups.entries()].filter(([, v]) => v.length > 1).map(([k]) => k);
  const hue = (k: string) => ['#fde68a', '#bbf7d0', '#bfdbfe', '#fbcfe8', '#ddd6fe', '#fed7aa'][shared.indexOf(k) % 6];
  const [onlyShared, setOnlyShared] = useState(false);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !getState().modal && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  const shown = onlyShared ? list.filter((e) => shared.includes(normLabel(e.label))) : list;
  return (
    <div className="find-panel loose-panel">
      <div className="find-head">
        <b className="loose-title">Loose ends</b>
        <span className="muted small">
          {plural(list.length, 'end')}
          {shared.length ? ` · ${plural(shared.length, 'shared name')}` : ''}
        </span>
        <div className="spacer" />
        {shared.length > 0 && (
          <label className="small" title="Only loose ends whose line label another loose end has too">
            <input type="checkbox" checked={onlyShared} onChange={(e) => setOnlyShared(e.target.checked)} /> Same names only
          </label>
        )}
        <button title="Close (Esc)" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="find-results">
        {!list.length && <div className="empty">No loose ends — every tag points somewhere and has its matching tag.</div>}
        {shown.map((e) => {
          const k = normLabel(e.label);
          const same = shared.includes(k) ? groups.get(k)! : null;
          // Exactly two loose halves with the same label: offer to link them.
          const pair = same && same.length === 2 && same.every((x) => x.half) ? same : null;
          const active = e.pageId === pageId && (selection.includes(e.tagId) || (!!e.connId && selection.includes(e.connId)));
          return (
            <div
              key={e.tagId}
              className={'find-hit loose-hit' + (active ? ' sel' : '')}
              onClick={() => revealOnPage(e.pageId, e.connId ?? e.tagId)}
              title={same ? `${plural(same.length, 'loose end')} share the name “${e.label.trim()}”` : 'Go to it'}
            >
              <span className="find-page">p.{e.pageIdx + 1}</span>
              <span className="loose-label" style={same ? { background: hue(k) } : undefined}>
                {e.label.trim() || <span className="muted">no label</span>}
              </span>{' '}
              <span>
                {e.device} {e.port}
              </span>{' '}
              <span className="muted">· {KIND_TEXT[e.kind]}</span>
              {mode === 'edit' && pair && pair[0] === e && (
                <button
                  className="loose-act"
                  title="Turn both ends into reference tags pointing at each other"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    linkLooseEnds(pair[0].half!, pair[1].half!);
                  }}
                >
                  Link pair
                </button>
              )}
              {mode === 'edit' && e.kind === 'nopartner' && (
                <button
                  className="loose-act"
                  title="Add the tag pointing back here at the far end"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    addTagPartner(e.tagId);
                  }}
                >
                  Add far tag
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Equipment list: look at it, then export it

export function EquipmentListDialog() {
  const project = useStore((s) => s.project);
  const { rows, parts } = useMemo(() => equipmentList(project), [project]);
  const [q, setQ] = useState('');
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const match = (cells: string[]) => terms.every((t) => cells.join(' ').toLowerCase().includes(t));
  const shown = rows.filter((r) => match(r.cells));
  const shownParts = parts.filter(match);
  const go = (deviceId: string) => {
    for (const pg of project.pages) {
      const o = pg.objects.find((x) => (x.kind === 'block' || x.kind === 'rackunit') && x.deviceId === deviceId);
      if (o) {
        close();
        revealOnPage(pg.id, o.id);
        return;
      }
    }
  };
  return (
    <Modal
      wide
      title={`Equipment list — ${plural(rows.length, 'device')}`}
      buttons={
        <>
          <span className="muted small">Click a device to go to it. Racks and rack components are counted by type below the devices.</span>
          <div className="spacer" />
          <button onClick={close}>Close</button>
          <button className="primary" disabled={!rows.length && !parts.length} onClick={() => void exportEquipmentListCmd()}>
            Export CSV…
          </button>
        </>
      }
    >
      <input autoFocus className="search" placeholder="Filter by manufacturer, model, name, rack…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="cable-table-wrap">
        <table className="cable-table">
          <thead>
            <tr>
              {EQUIPMENT_HEAD.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.deviceId} onClick={() => go(r.deviceId)} title="Go to this device">
                {r.cells.map((c, i) => (
                  <td key={i}>{i === 3 ? <b>{c}</b> : c}</td>
                ))}
              </tr>
            ))}
            {!shown.length && (
              <tr>
                <td colSpan={7} className="empty">
                  {rows.length ? 'No device matches.' : 'No devices in this project yet.'}
                </td>
              </tr>
            )}
            {shownParts.length > 0 && (
              <tr className="table-sub">
                {EQUIPMENT_PARTS_HEAD.map((h, i) => (
                  <th key={i}>{h}</th>
                ))}
              </tr>
            )}
            {shownParts.map((r, i) => (
              <tr key={'p' + i} className="nolink">
                {r.map((c, j) => (
                  <td key={j}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}
