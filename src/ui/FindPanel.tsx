// Find across all pages: devices (friendly name, manufacturer, model), cables (line labels, snake labels)
// and text (text boxes, shapes, callouts, containers).
import { useEffect, useMemo, useRef, useState } from 'react';
import { setState, useStore } from '../state/store';
import type { Project } from '../model/types';
import { blockFor } from '../model/blockGeometry';
import { unitDef } from '../model/rack';
import { describeConnection } from '../state/actions';

export interface FindHit {
  kind: 'device' | 'cable' | 'snake' | 'text';
  pageId: string;
  pageIdx: number;
  id: string;
  title: string;
  detail: string;
}

/** Every whitespace-separated word of the query must appear (case-insensitive). */
function matcher(q: string) {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  return (text: string) => terms.length > 0 && terms.every((t) => text.toLowerCase().includes(t));
}

const KIND_NAME: Record<string, string> = { text: 'Text box', rect: 'Rectangle', ellipse: 'Ellipse', callout: 'Callout', container: 'Container', tag: 'Reference tag' };

export function findInProject(project: Project, q: string): FindHit[] {
  const match = matcher(q);
  const devices: FindHit[] = [];
  const cables: FindHit[] = [];
  const texts: FindHit[] = [];
  project.pages.forEach((pg, pageIdx) => {
    for (const o of pg.objects) {
      if (o.kind !== 'block' && !(o.kind === 'rackunit' && o.deviceId)) continue;
      const dev = project.devices[o.deviceId];
      if (!dev) continue;
      const def = o.kind === 'block' ? blockFor(project, o).base : unitDef(project, o);
      const make = def ? `${def.manufacturer} ${def.model}`.trim() : '';
      if (!match(`${dev.name} ${make}`)) continue;
      devices.push({ kind: 'device', pageId: pg.id, pageIdx, id: o.id, title: dev.name || def?.model || '(unnamed)', detail: make + (o.kind === 'rackunit' ? ' · in a rack elevation' : '') });
    }
    for (const o of pg.objects) {
      const text = 'text' in o && typeof o.text === 'string' ? o.text.trim() : '';
      if (!text || !match(text)) continue;
      // Show the line that matches (or the first line), shortened.
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
      const line = lines.find((l) => match(l)) ?? lines[0] ?? text;
      const title = line.length > 60 ? line.slice(0, 58) + '…' : line;
      texts.push({ kind: 'text', pageId: pg.id, pageIdx, id: o.id, title, detail: KIND_NAME[o.kind] ?? o.kind });
    }
    for (const c of pg.connections) {
      if (!c.label || !match(c.label)) continue;
      cables.push({ kind: 'cable', pageId: pg.id, pageIdx, id: c.id, title: c.label, detail: describeConnection(project, pg, { ...c, label: '' }) });
    }
    for (const b of pg.bundles ?? []) {
      if (!b.label || !match(b.label)) continue;
      cables.push({ kind: 'snake', pageId: pg.id, pageIdx, id: b.id, title: b.label, detail: `Snake of ${b.connIds.length} lines` });
    }
  });
  return [...devices, ...cables, ...texts];
}

/** Go to a hit: its page, select it, and bring it into view. */
export function goToHit(h: FindHit) {
  setState({ pageId: h.pageId, selection: [h.id], selectedPorts: [] });
  window.setTimeout(() => window.dispatchEvent(new CustomEvent('schema:reveal', { detail: h.id })), 60);
}

export function FindPanel({ onClose }: { onClose: () => void }) {
  const project = useStore((s) => s.project);
  const pageId = useStore((s) => s.pageId);
  const selection = useStore((s) => s.selection);
  const [q, setQ] = useState('');
  const [cur, setCur] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => findInProject(project, q), [project, q]);
  useEffect(() => {
    inputRef.current?.focus();
    const focus = () => {
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener('schema:find', focus);
    return () => window.removeEventListener('schema:find', focus);
  }, []);
  useEffect(() => setCur(-1), [q]);
  const go = (i: number) => {
    if (!hits.length) return;
    const k = ((i % hits.length) + hits.length) % hits.length;
    setCur(k);
    goToHit(hits[k]);
  };
  const devs = hits.filter((h) => h.kind === 'device');
  const cabs = hits.filter((h) => h.kind === 'cable' || h.kind === 'snake');
  const txts = hits.filter((h) => h.kind === 'text');
  const row = (h: FindHit) => {
    const i = hits.indexOf(h);
    const active = i === cur || (h.pageId === pageId && selection.length === 1 && selection[0] === h.id);
    return (
      <div key={h.kind + h.id} className={'find-hit' + (active ? ' sel' : '')} onClick={() => go(i)} title="Go to it">
        <span className="find-page">p.{h.pageIdx + 1}</span>
        <b>{h.title}</b> <span className="muted">{h.detail}</span>
      </div>
    );
  };
  return (
    <div className="find-panel" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="find-head">
        <input
          ref={inputRef}
          className="search"
          placeholder="Find devices, cable labels or text…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              go(e.shiftKey ? cur - 1 : cur + 1);
            }
          }}
        />
        <span className="muted small find-count">{q.trim() ? (hits.length ? `${cur >= 0 ? cur + 1 + ' / ' : ''}${hits.length}` : 'none') : ''}</span>
        <button title="Previous (Shift+Enter)" disabled={!hits.length} onClick={() => go(cur - 1)}>
          ↑
        </button>
        <button title="Next (Enter)" disabled={!hits.length} onClick={() => go(cur + 1)}>
          ↓
        </button>
        <button title="Close (Esc)" onClick={onClose}>
          ✕
        </button>
      </div>
      {q.trim() && (
        <div className="find-results">
          {devs.length > 0 && <div className="find-group">Devices ({devs.length})</div>}
          {devs.map(row)}
          {cabs.length > 0 && <div className="find-group">Cables ({cabs.length})</div>}
          {cabs.map(row)}
          {txts.length > 0 && <div className="find-group">Text ({txts.length})</div>}
          {txts.map(row)}
          {!hits.length && <div className="empty">Nothing on any page matches “{q.trim()}”.</div>}
        </div>
      )}
    </div>
  );
}

/** Open the Find panel (or focus it if open). */
export function openFind() {
  window.dispatchEvent(new CustomEvent('schema:find'));
}
