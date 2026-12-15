// View mode's right-hand panel: read-only details of what's highlighted, with ways to follow a
// cable to its other end.
import { currentPage, useStore, setState } from '../state/store';
import type { BlockObj, Connection, Endpoint, Page, Project, TagObj } from '../model/types';
import { isPortEndpoint } from '../model/types';
import { connEnds, type CableEnd } from '../model/cableList';
import { connSignal } from '../model/signals';
import { blockFor, findPort } from '../model/blockGeometry';
import { devicePages, tagTargetPage, tagText } from '../model/tags';
import { followTag, plural } from '../state/actions';
import { setMode } from '../state/fileOps';

const endText = (e: CableEnd) => [e.device, e.port].filter(Boolean).join(' ') + (e.connector ? ` (${e.connector})` : '');

function tagAt(page: Page, e: Endpoint): TagObj | null {
  const o = page.objects.find((x) => x.id === e.objId);
  return o?.kind === 'tag' ? o : null;
}

/** One cable: label, signal, from → to; ends at reference tags offer to follow them. */
function CableCard({ project, page, c, title }: { project: Project; page: Page; c: Connection; title?: string }) {
  const ends = connEnds(project, page, c);
  const signal = connSignal(project, page, c) || ends.from.signal || ends.to.signal;
  const tags = [c.from, c.to].map((e) => tagAt(page, e)).filter((t): t is TagObj => !!t && !t.open && !!t.target);
  return (
    <div className="info-card">
      <div className="info-head">
        <b>{title ?? (c.label || 'Unlabelled cable')}</b>
        {signal && <span className="info-chip">{signal}</span>}
      </div>
      <div className="info-route">
        <div>
          <span className="muted">From</span> {endText(ends.from)}
        </div>
        <div>
          <span className="muted">To</span> {endText(ends.to)}
        </div>
      </div>
      {tags.map((t) => {
        const pi = tagTargetPage(project, t);
        return (
          <button key={t.id} className="info-follow" onClick={() => followTag(t)} title="Same as double-clicking the tag">
            Follow to page {pi + 1} → {tagText(project, t).replace(/^(TO|FROM) \(\S+\) /, '')}
          </button>
        );
      })}
    </div>
  );
}

export function InfoPanel() {
  const project = useStore((s) => s.project);
  const selection = useStore((s) => s.selection);
  const selectedPorts = useStore((s) => s.selectedPorts);
  const page = useStore((s) => currentPage(s));
  const pageIdx = project.pages.indexOf(page);
  const sel = new Set(selection);
  const conns = page.connections.filter((c) => sel.has(c.id));
  const bundles = (page.bundles ?? []).filter((b) => sel.has(b.id));
  const objs = page.objects.filter((o) => sel.has(o.id));
  const nothing = !conns.length && !bundles.length && !objs.length;
  const cables = page.connections.length;
  const devices = Object.keys(project.devices).length;

  return (
    <div className="panel props info-panel">
      <div className="panel-title">Details</div>
      {selectedPorts.length > 0 &&
        selectedPorts.slice(0, 1).map((sp) => {
          const o = page.objects.find((x) => x.id === sp.objId);
          if (o?.kind !== 'block') return null;
          const def = blockFor(project, o).def;
          const port = def && findPort(def, sp.portId)?.port;
          return (
            <div key={sp.portId} className="section">
              <div className="sub">Port</div>
              <div>
                <b>
                  {project.devices[o.deviceId]?.name || def?.model} {port?.name}
                </b>
              </div>
              <div className="muted">{[port?.signal, port?.connector].filter(Boolean).join(' · ')}</div>
            </div>
          );
        })}
      {conns.length > 0 && (
        <div className="section">
          <div className="sub">{conns.length === 1 ? 'Cable' : `${conns.length} cables`}</div>
          {conns.slice(0, 12).map((c) => (
            <CableCard key={c.id} project={project} page={page} c={c} />
          ))}
          {conns.length > 12 && <div className="muted">… and {conns.length - 12} more</div>}
        </div>
      )}
      {bundles.map((b) => (
        <div key={b.id} className="section">
          <div className="sub">Snake {b.label && <b>{b.label}</b>}</div>
          <div className="muted">{plural(b.connIds.length, 'cable')} in one bundle:</div>
          {page.connections
            .filter((c) => b.connIds.includes(c.id))
            .map((c) => (
              <CableCard key={c.id} project={project} page={page} c={c} />
            ))}
        </div>
      ))}
      {objs.map((o) => {
        if (o.kind === 'block') return <DeviceInfo key={o.id} project={project} page={page} o={o} />;
        if (o.kind === 'tag')
          return (
            <div key={o.id} className="section">
              <div className="sub">{o.open ? 'Open end' : 'Reference tag'}</div>
              <div>
                <b>{tagText(project, o)}</b>
              </div>
              {o.open ? (
                <div className="muted">Where this cable goes isn't known yet.</div>
              ) : (
                <button className="info-follow" onClick={() => followTag(o)}>
                  Go to the other end (page {tagTargetPage(project, o) + 1})
                </button>
              )}
            </div>
          );
        return null;
      })}
      {nothing && (
        <div className="section page-section">
          <div>
            <b>{project.info.name || 'Untitled project'}</b>
            {project.info.revision && <span className="muted"> · Rev. {project.info.revision}</span>}
          </div>
          <div className="muted">
            Page {pageIdx + 1} of {project.pages.length}: {page.name}
          </div>
          <div className="muted">
            {plural(devices, 'device')} in the project · {plural(cables, 'line')} on this page
          </div>
          <div className="info-tips">
            <b>View mode</b> — nothing can be changed here.
            <ul>
              <li>Click a cable to highlight it from end to end.</li>
              <li>Click a device or a port to highlight its cables.</li>
              <li>Double-click a reference tag to go to its other end; the port and cable there are highlighted.</li>
              <li>Ctrl+F finds devices and cable numbers on every page.</li>
              <li>Drag anywhere to move around; Ctrl+wheel zooms.</li>
            </ul>
          </div>
          <button className="primary" onClick={() => setMode('edit')}>
            Edit this project
          </button>
        </div>
      )}
    </div>
  );
}

function DeviceInfo({ project, page, o }: { project: Project; page: Page; o: BlockObj }) {
  const { dev, def } = blockFor(project, o);
  const pages = dev ? devicePages(project, dev.id) : [];
  const lines = page.connections.filter((c) => c.from.objId === o.id || c.to.objId === o.id);
  const portName = (c: Connection) => {
    const e = [c.from, c.to].find((x) => x.objId === o.id && isPortEndpoint(x)) as { portId: string } | undefined;
    return (e && def && findPort(def, e.portId)?.port.name) || '';
  };
  return (
    <div className="section">
      <div className="sub">Device</div>
      <div>
        <b>{dev?.name || '(no name)'}</b>
      </div>
      <div className="muted">
        {def?.manufacturer} {def?.model}
      </div>
      {pages.length > 1 && (
        <div className="info-pages">
          On pages{' '}
          {pages.map((i) => (
            <button key={i} className={'pg-link' + (project.pages[i] === page ? ' cur' : '')} onClick={() => setState({ pageId: project.pages[i].id, selection: [], selectedPorts: [] })}>
              {i + 1}
            </button>
          ))}
        </div>
      )}
      {lines.length > 0 && <div className="sub">{plural(lines.length, 'cable')} on this page</div>}
      {lines.map((c) => {
        const ends = connEnds(project, page, c);
        const mineFrom = c.from.objId === o.id;
        const far = mineFrom ? ends.to : ends.from;
        return (
          <div key={c.id} className="info-line" onClick={() => setState({ selection: [c.id], selectedPorts: [] })} title="Highlight this cable">
            <span className="info-port">{portName(c)}</span> {mineFrom ? '→' : '←'} {endText(far)} {c.label && <span className="info-chip">{c.label}</span>}
          </div>
        );
      })}
    </div>
  );
}
