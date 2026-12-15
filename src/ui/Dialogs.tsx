import { useEffect, useMemo, useState } from 'react';
import { getState, nextLabel, redo, setState, toast, undo, updateProject, useStore } from '../state/store';
import { savePrefs, type Prefs } from '../state/prefs';
import { fileToImageAsset, pickFile, download } from '../io/files';
import { newId } from '../model/ids';
import { exportPdfCmd, listBackups, restoreBackup, downloadBackup, type BackupRecord } from '../state/fileOps';
import { DEFAULT_SIGNAL_TYPES, PAGE_SIZES } from '../model/defaults';
import type { PageSizeId, Project, SignalStyle, TagObj } from '../model/types';
import { SIGNAL_COLOR_SUGGESTIONS } from '../model/signals';
import { ColorSwatch } from './controls';
import { ProjectSettingsBody } from './ProjectSettings';
import { linkLooseEnds, looseEndList, setTagTarget, type LooseHalf } from '../state/actions';
import { devicePages, tagText } from '../model/tags';

const close = () => setState({ modal: null });

export function Modal({ title, children, buttons, wide, onClose = close }: { title: string; children: React.ReactNode; buttons: React.ReactNode; wide?: boolean; onClose?: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? '' : ' small')}>
        <div className="modal-title">{title}</div>
        {children}
        <div className="modal-buttons">{buttons}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

export function PrefsDialog() {
  const [p, setP] = useState<Prefs>(getState().prefs);
  const set = <K extends keyof Prefs>(k: K, v: Prefs[K]) => setP({ ...p, [k]: v });
  const save = () => {
    savePrefs(p);
    setState({ prefs: p });
    close();
  };
  return (
    <Modal
      title="App preferences"
      buttons={
        <>
          <button
            title="Save these preferences to a file (e.g. to use them on another computer)"
            onClick={() => download(new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' }), 'schema-preferences.json')}
          >
            Export preferences…
          </button>
          <button
            onClick={async () => {
              const f = await pickFile('.json');
              if (!f) return;
              try {
                setP({ ...p, ...JSON.parse(await f.text()) });
                toast('Preferences loaded — click Save to apply.');
              } catch {
                toast('Not a valid preferences file.', 'error');
              }
            }}
          >
            Import preferences…
          </button>
          <div className="spacer" />
          <button onClick={close}>Cancel</button>
          <button className="primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      <div className="form">
        <div className="muted small">
          App settings for this browser. Everything printed in the title block (project, designer, logo) is in <b>Title block</b>, where you can also
          save your designer details as the default for new projects.
        </div>
        <div className="sub">New projects</div>
        <label>
          Page size{' '}
          <select value={p.defaultPageSize} onChange={(e) => set('defaultPageSize', e.target.value as PageSizeId)}>
            {Object.entries(PAGE_SIZES).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Grid size (pt){' '}
          <input type="number" min={1} max={72} value={p.gridSize} onChange={(e) => set('gridSize', Math.max(1, Number(e.target.value) || 9))} />
        </label>
        <div className="sub">Saving</div>
        <div className="muted" style={{ fontSize: 12 }}>Changes are saved into the open .schema file automatically (a moment after each change), and kept in the browser as well.</div>
        <label>
          Backups to keep <input type="number" min={1} max={200} value={p.backupsToKeep} onChange={(e) => set('backupsToKeep', Math.max(1, Number(e.target.value) || 20))} />
        </label>
        <div className="sub">Signal types for new projects</div>
        <div className="muted small">Each project keeps its own list (Settings → Project settings); this is the list new projects start with.</div>
        <button onClick={() => setState({ modal: { kind: 'signalTypes', scope: 'app' } })}>Edit default signal types…</button>
      </div>
    </Modal>
  );
}

export function SignalTypesDialog({ scope }: { scope: 'app' | 'project' }) {
  const prefs = useStore((s) => s.prefs);
  const project = useStore((s) => s.project);
  const cur = scope === 'app' ? prefs.signalTypes : project.signalTypes ?? prefs.signalTypes;
  const [text, setText] = useState(cur.join('\n'));
  const done = () => setState({ modal: scope === 'app' ? { kind: 'prefs' } : { kind: 'projectSettings' } });
  return (
    <Modal
      title={scope === 'app' ? 'Default signal types (new projects)' : 'Signal types — this project'}
      onClose={done}
      buttons={
        <>
          {scope === 'project' && (
            <button title="Replace this project's list with your default list (Preferences)" onClick={() => setText(prefs.signalTypes.join('\n'))}>
              Use my default list
            </button>
          )}
          <button onClick={() => setText(DEFAULT_SIGNAL_TYPES.join('\n'))}>Built-in list</button>
          <div className="spacer" />
          <button onClick={done}>Cancel</button>
          <button
            className="primary"
            onClick={() => {
              const list = [...new Set(text.split(/\r?\n/).map((s) => s.trim().toUpperCase()).filter(Boolean))];
              if (scope === 'app') {
                const p = { ...prefs, signalTypes: list };
                savePrefs(p);
                setState({ prefs: p });
              } else {
                nextLabel('Edit signal types');
                updateProject((d) => void (d.signalTypes = list));
              }
              done();
            }}
          >
            Save
          </button>
        </>
      }
    >
      <div className="muted small">
        One per line.{' '}
        {scope === 'app'
          ? 'New projects start with this list; each project can then have its own.'
          : 'Suggested in the block editor and listed under signal colours for this project.'}
      </div>
      <textarea className="textedit" rows={16} value={text} onChange={(e) => setText(e.target.value)} />
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------

/** Line colour / style per signal type (saved in the project, so the PDF looks the same for everyone). */
/** Signal colours are edited from Project settings; closing goes back there. */
const back = () => setState({ modal: { kind: 'projectSettings' } });

export function ProjectSettingsDialog() {
  return (
    <Modal
      title="Project settings"
      buttons={
        <>
          <div className="spacer" />
          <button className="primary" onClick={close}>
            Done
          </button>
        </>
      }
    >
      <div className="muted small">Saved in this project and used on every page. Changes apply right away (and can be undone).</div>
      <div className="projsettings">
        <ProjectSettingsBody />
      </div>
    </Modal>
  );
}

export function SignalColorsDialog() {
  const project = useStore((s) => s.project);
  const prefs = useStore((s) => s.prefs);
  const [styles, setStyles] = useState<Record<string, SignalStyle>>({ ...(project.signalStyles ?? {}) });
  const [on, setOn] = useState(project.signalColors ?? true);
  // Signal types: the preference list plus any used on blocks in this project.
  const used = new Set<string>();
  for (const d of Object.values(project.blockDefs)) for (const p of [...d.left, ...d.right]) if (p.signal) used.add(p.signal.toUpperCase());
  const types = [...new Set([...(project.signalTypes ?? prefs.signalTypes), ...used, ...Object.keys(styles)])];
  const set = (t: string, v: SignalStyle | null) => {
    const n = { ...styles };
    if (v) n[t] = v;
    else delete n[t];
    setStyles(n);
  };
  return (
    <Modal
      title="Signal colours"
      onClose={back}
      buttons={
        <>
          <button
            title="Fill in suggested colours for the signal types that have none"
            onClick={() => {
              const n = { ...styles };
              for (const t of types) if (!n[t] && SIGNAL_COLOR_SUGGESTIONS[t]) n[t] = { color: SIGNAL_COLOR_SUGGESTIONS[t] };
              setStyles(n);
            }}
          >
            Suggest colours
          </button>
          <button onClick={() => setStyles({})}>Clear all</button>
          <div className="spacer" />
          <button onClick={back}>Cancel</button>
          <button
            className="primary"
            onClick={() => {
              nextLabel('Signal colours');
              updateProject((d) => {
                d.signalStyles = styles;
                d.signalColors = on;
              });
              back();
            }}
          >
            Save
          </button>
        </>
      }
    >
      <label className="check">
        <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> Colour lines by signal type
      </label>
      <div className="muted small">
        Lines that are still black take their signal type's colour (and dash). A line you've given its own colour keeps it. Saved in this project.
      </div>
      <div className="sigtable">
        {types.map((t) => {
          const st = styles[t];
          return (
            <div key={t} className="sigrow">
              <span className="signame">{t}</span>
              <ColorSwatch value={st?.color ?? '#000000'} defaultColor="#000000" defaultLabel="Black (no colour)" onChange={(c) => set(t, c && c !== '#000000' ? { ...st, color: c } : st?.dash ? { ...st, color: '#000000' } : null)} />
              <select value={st?.dash ?? 'solid'} onChange={(e) => set(t, { color: st?.color ?? '#000000', dash: e.target.value === 'solid' ? undefined : (e.target.value as SignalStyle['dash']) })}>
                <option value="solid">Solid</option>
                <option value="dashed">Dashed</option>
                <option value="dotted">Dotted</option>
              </select>
              <svg width="60" height="10">
                <line x1="2" y1="5" x2="58" y2="5" stroke={st?.color ?? '#000'} strokeWidth="1.5" strokeDasharray={st?.dash === 'dashed' ? '6 3' : st?.dash === 'dotted' ? '1.5 3' : undefined} />
              </svg>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------

export function TitleBlockDialog() {
  const project = useStore((s) => s.project);
  const prefs = useStore((s) => s.prefs);
  const [info, setInfo] = useState(project.info);
  const [logo, setLogo] = useState(info.logoAssetId ? project.assets[info.logoAssetId] ?? null : null);
  const set = <K extends keyof typeof info>(k: K, v: (typeof info)[K]) => setInfo({ ...info, [k]: v });
  const save = () => {
    nextLabel('Edit title block');
    updateProject((d) => {
      const oldLogo = d.info.logoAssetId;
      const cur = oldLogo ? d.assets[oldLogo] : null;
      let logoId = oldLogo;
      if (logo !== cur) {
        if (oldLogo) delete d.assets[oldLogo];
        logoId = null;
        if (logo) {
          logoId = newId('as');
          d.assets[logoId] = logo;
        }
      }
      d.info = { ...info, logoAssetId: logoId };
    });
    close();
  };
  const saveDefaults = () => {
    const p = { ...prefs, designerName: info.designerName, copyright: info.copyright, phone: info.phone, email: info.email, logo };
    savePrefs(p);
    setState({ prefs: p });
    toast('Designer details and logo saved as the default for new projects.');
  };
  const useDefaults = () => {
    setInfo({ ...info, designerName: prefs.designerName, copyright: prefs.copyright, phone: prefs.phone, email: prefs.email });
    setLogo(prefs.logo);
  };
  const field = (k: 'name' | 'address' | 'designerName' | 'copyright' | 'phone' | 'email' | 'revision', label: string, multiline = false, placeholder = '') => (
    <label>
      {label}
      {multiline ? (
        <textarea rows={2} value={info[k]} placeholder={placeholder} onChange={(e) => set(k, e.target.value)} />
      ) : (
        <input value={info[k]} placeholder={placeholder} onChange={(e) => set(k, e.target.value)} />
      )}
    </label>
  );
  return (
    <Modal
      title="Title block"
      buttons={
        <>
          <div className="spacer" />
          <button onClick={close}>Cancel</button>
          <button className="primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      <div className="form">
        <div className="muted small">Everything printed in the title block of this project. Saved with the project file.</div>
        <div className="sub">Logo</div>
        <label>
          Logo{' '}
          <span>
            {logo ? <img className="logo-thumb" src={`data:${logo.mime};base64,${logo.data}`} /> : <span className="muted">none</span>}{' '}
            <button
              onClick={async () => {
                const f = await pickFile('image/png,image/jpeg');
                if (!f) return;
                try {
                  setLogo(await fileToImageAsset(f));
                } catch (e) {
                  toast((e as Error).message, 'error');
                }
              }}
            >
              Choose…
            </button>{' '}
            {logo && <button onClick={() => setLogo(null)}>Remove</button>}
          </span>
        </label>
        <div className="sub">Project</div>
        {field('address', 'Project address', true)}
        {field('name', 'Project name', true, 'e.g. Sojourn Campus Church Technology Systems')}
        {field('revision', 'Revision', false, 'e.g. 5.1')}
        <label>
          Created <input type="date" value={info.created.slice(0, 10)} onChange={(e) => set('created', new Date(e.target.value + 'T12:00:00').toISOString())} />
        </label>
        <label>
          Modified <span className="muted">{new Date(info.modified).toLocaleString()} (updates when you save)</span>
        </label>
        <div className="sub">Designer</div>
        {field('designerName', 'Designed by')}
        {field('copyright', 'Copyright', false, 'e.g. Adam Rollin 2025 (printed as "Copyright © …")')}
        {field('phone', 'Phone')}
        {field('email', 'Email')}
        <div className="btnrow">
          <button onClick={saveDefaults} title="New projects will start with these designer details and logo">
            Save designer &amp; logo as my default
          </button>
          <button onClick={useDefaults} title="Fill in the designer details and logo from your saved default">
            Use my default
          </button>
        </div>
        <div className="muted small">Page names and numbers come from the page tabs. Anything you place in the title block on page 1 repeats on every page.</div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------

export function ExportPdfDialog() {
  const pages = useStore((s) => s.project.pages);
  const pageId = useStore((s) => s.pageId);
  const cur = pages.findIndex((p) => p.id === pageId) + 1;
  const [mode, setMode] = useState<'all' | 'current' | 'range'>('all');
  const [range, setRange] = useState(`1-${pages.length}`);
  const [busy, setBusy] = useState(false);
  const parseRange = (): number[] => {
    const out = new Set<number>();
    for (const part of range.split(',')) {
      const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
      if (!m) continue;
      const a = parseInt(m[1], 10);
      const b = m[2] ? parseInt(m[2], 10) : a;
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= pages.length) out.add(i - 1);
    }
    return [...out].sort((a, b) => a - b);
  };
  const indices = mode === 'all' ? pages.map((_, i) => i) : mode === 'current' ? [cur - 1] : parseRange();
  return (
    <Modal
      title="Export PDF"
      buttons={
        <>
          <button onClick={close}>Cancel</button>
          <button
            className="primary"
            disabled={!indices.length || busy}
            onClick={async () => {
              setBusy(true);
              await exportPdfCmd(indices);
              setBusy(false);
              close();
            }}
          >
            {busy ? 'Exporting…' : `Export ${indices.length} page${indices.length === 1 ? '' : 's'}`}
          </button>
        </>
      }
    >
      <div className="form">
        <label>
          <input type="radio" checked={mode === 'all'} onChange={() => setMode('all')} /> All pages ({pages.length})
        </label>
        <label>
          <input type="radio" checked={mode === 'current'} onChange={() => setMode('current')} /> Current page ({cur})
        </label>
        <label>
          <input type="radio" checked={mode === 'range'} onChange={() => setMode('range')} /> Pages{' '}
          <input value={range} onChange={(e) => setRange(e.target.value)} onFocus={() => setMode('range')} placeholder="e.g. 1-3, 5" />
        </label>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------

export function BackupsDialog() {
  const [list, setList] = useState<BackupRecord[] | null>(null);
  useEffect(() => {
    void listBackups().then(setList);
  }, []);
  return (
    <Modal title="Backups" wide buttons={<button onClick={close}>Close</button>}>
      <div className="muted small">
        The open project is autosaved in this browser continuously. A backup snapshot is kept every 5 minutes while editing and on every save
        (the most recent {getState().prefs.backupsToKeep} are kept).
      </div>
      <table className="backups">
        <thead>
          <tr>
            <th>When</th>
            <th>Project</th>
            <th>File</th>
            <th>Kind</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list?.map((b, i) => (
            <tr key={i}>
              <td>{new Date(b.at).toLocaleString()}</td>
              <td>{b.name}</td>
              <td>{b.fileName}</td>
              <td>{b.reason}</td>
              <td>
                <button
                  onClick={() => {
                    close();
                    restoreBackup(b);
                  }}
                >
                  Restore
                </button>{' '}
                <button onClick={() => downloadBackup(b)}>Download</button>
              </td>
            </tr>
          ))}
          {list && !list.length && (
            <tr>
              <td colSpan={5} className="muted">
                No backups yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------

export function HistoryDialog() {
  const pastLog = useStore((s) => s.pastLog);
  const futureLog = useStore((s) => s.futureLog);
  const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  // Newest first: undone steps (greyed, can be redone) above the current state, then applied steps.
  const undone = futureLog.map((e, i) => ({ e, i })).reverse();
  const done = pastLog.map((e, i) => ({ e, i })).reverse();
  const undoTo = (i: number) => {
    // Undo step i and everything after it.
    for (let n = pastLog.length - i; n > 0; n--) undo();
  };
  const redoTo = (i: number) => {
    for (let n = i + 1; n > 0; n--) redo();
  };
  return (
    <Modal title="History" wide buttons={<button onClick={close}>Close</button>}>
      <div className="muted small">
        Every change in this session, newest first. “Undo to here” undoes that step and everything after it; undone steps can be redone until you
        make a new change. ({pastLog.length} step{pastLog.length === 1 ? '' : 's'} can be undone.)
      </div>
      <div className="history">
        {undone.map(({ e, i }) => (
          <div key={'f' + i} className="hist undone">
            <span className="time">{time(e.at)}</span>
            <span className="label">{e.label}</span>
            <button onClick={() => redoTo(i)}>Redo to here</button>
            {e.details && <Details details={e.details} />}
          </div>
        ))}
        <div className="hist now">— current state —</div>
        {done.map(({ e, i }) => (
          <div key={'p' + i} className="hist">
            <span className="time">{time(e.at)}</span>
            <span className="label">{e.label}</span>
            <button onClick={() => undoTo(i)}>Undo to here</button>
            {e.details && <Details details={e.details} />}
          </div>
        ))}
        {!done.length && !undone.length && <div className="muted">No changes yet.</div>}
      </div>
    </Modal>
  );
}

function Details({ details }: { details: string[] }) {
  return (
    <ul className="details">
      {details.slice(0, 40).map((d, k) => (
        <li key={k}>{d}</li>
      ))}
      {details.length > 40 && <li>…and {details.length - 40} more</li>}
    </ul>
  );
}

// ---------------------------------------------------------------------------------------------

/** Pick the device (and optionally the port) a reference tag points to. */
export function TagTargetDialog({ objId, isNew, fromOpen }: { objId: string; isNew: boolean; fromOpen?: boolean }) {
  const project = useStore((s) => s.project);
  const tag = project.pages.flatMap((p) => p.objects).find((o) => o.id === objId) as TagObj | undefined;
  const [q, setQ] = useState('');
  const [devId, setDevId] = useState(tag?.target?.deviceId ?? '');
  const [portId, setPortId] = useState(tag?.target?.portId ?? '');
  const [sugIdx, setSugIdx] = useState(-1);
  const [sugOpen, setSugOpen] = useState(true);
  const cancel = () => {
    close();
    if (isNew || fromOpen) undo(); // removes the new tag (and its line) again / back to an open end
  };
  const ok = (dev = devId, port = portId) => {
    close();
    if (dev) setTagTarget(objId, { deviceId: dev, portId: port || undefined });
  };
  // Other tags in the project matching what's typed: loose ends (by their line label) and tags.
  const suggestions = useMemo(() => tagSuggestions(project, objId, q), [project, objId, q]);
  const pick = (sg: TagSuggestion) => {
    close();
    const mine = looseEndList(getState().project).find((e) => e.tagId === objId)?.half;
    // Two loose halves: link them both ways. Otherwise point this tag where the suggestion leads.
    if (sg.half && mine) linkLooseEnds(mine, sg.half);
    else setTagTarget(objId, sg.target);
  };
  if (!tag) return null;
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const devices = Object.values(project.devices)
    .map((d) => ({ d, def: project.blockDefs[d.defId], pages: devicePages(project, d.id) }))
    .filter(({ d, def }) => terms.every((t) => `${d.name} ${def?.manufacturer} ${def?.model}`.toLowerCase().includes(t)))
    .sort((a, b) => a.d.name.localeCompare(b.d.name, undefined, { numeric: true }));
  const sel = devId ? project.devices[devId] : undefined;
  const def = sel && project.blockDefs[sel.defId];
  const showSug = sugOpen && q.trim() !== '' && suggestions.length > 0;
  return (
    <Modal
      title="Reference tag — where does this line go?"
      onClose={cancel}
      buttons={
        <>
          <div className="spacer" />
          <button onClick={cancel}>{isNew ? 'Cancel (remove tag)' : fromOpen ? 'Cancel (keep open end)' : 'Cancel'}</button>
          <button className="primary" disabled={!devId} onClick={() => ok()}>
            OK
          </button>
        </>
      }
    >
      <div className="form">
        <div className="autocomplete">
          <input
            autoFocus
            className="search"
            placeholder="Search devices — or type a tag / cable label to match it…"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setSugIdx(-1);
              setSugOpen(true);
            }}
            onBlur={() => window.setTimeout(() => setSugOpen(false), 150)}
            onFocus={() => setSugOpen(true)}
            onKeyDown={(e) => {
              if (showSug && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault();
                const n = suggestions.length;
                setSugIdx((i) => (e.key === 'ArrowDown' ? (i + 1) % n : (i - 1 + n) % n));
                return;
              }
              if (e.key === 'Escape' && showSug) {
                e.stopPropagation();
                setSugOpen(false);
                return;
              }
              if (e.key === 'Enter') {
                if (showSug && sugIdx >= 0) pick(suggestions[sugIdx]);
                else if (devices.length) ok(devices[0].d.id, '');
                else if (showSug && suggestions.length) pick(suggestions[0]);
              }
            }}
          />
          {showSug && (
            <div className="ac-pop">
              <div className="ac-head">Matching tags in this project</div>
              {suggestions.map((sg, i) => (
                <div key={sg.key} className={'ac-item' + (i === sugIdx ? ' sel' : '')} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(sg)} onMouseEnter={() => setSugIdx(i)}>
                  <b>{sg.title}</b> <span className="muted">{sg.detail}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="quicklist devpick">
          {devices.map(({ d, def: df, pages }) => (
            <div key={d.id} className={'quickitem' + (d.id === devId ? ' sel' : '')} onClick={() => (setDevId(d.id), setPortId(''))} onDoubleClick={() => ok(d.id, '')}>
              <b>{d.name}</b> <span className="muted">{df ? `${df.manufacturer} ${df.model}` : ''} · page {pages.map((i) => i + 1).join(', ')}</span>
            </div>
          ))}
          {!devices.length && <div className="empty">No devices{q ? ' match' : ' in this project yet'}.</div>}
        </div>
        {def && (
          <label>
            Port (optional){' '}
            <select value={portId} onChange={(e) => setPortId(e.target.value)}>
              <option value="">(whole device)</option>
              {[...def.left, ...def.right].map((p) => (
                <option key={p.id} value={p.id}>
                  {p.dir} · {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="muted small">
          The tag reads TO/FROM (page) NAME and keeps itself up to date when pages move or devices are renamed. Picking a matching loose end links the two ends with tags pointing at each other.
        </div>
      </div>
    </Modal>
  );
}

interface TagSuggestion {
  key: string;
  title: string;
  detail: string;
  /** Where this tag would point. */
  target: { deviceId: string; portId?: string };
  /** A loose end: link both ways. */
  half?: LooseHalf;
}

/** Tags and loose ends elsewhere in the project whose label / text / device / port match the words typed. */
function tagSuggestions(project: Project, selfId: string, q: string): TagSuggestion[] {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const match = (t: string) => terms.every((w) => t.toLowerCase().includes(w));
  const out: TagSuggestion[] = [];
  // Loose ends: the line's label is the cable's name.
  for (const e of looseEndList(project)) {
    if (e.tagId === selfId || !e.half) continue;
    if (!match(`${e.label} ${e.device} ${e.port}`)) continue;
    out.push({
      key: 'l' + e.tagId,
      title: e.label.trim() || `${e.device} ${e.port}`,
      detail: `loose end at ${e.device} ${e.port} · p.${e.pageIdx + 1}`,
      target: { deviceId: e.half.deviceId, portId: e.half.portId },
      half: e.half,
    });
  }
  // Reference tags that point somewhere: this one can point to the same place.
  const seen = new Set<string>();
  project.pages.forEach((pg, pi) => {
    for (const o of pg.objects) {
      if (o.kind !== 'tag' || o.open || !o.target || o.id === selfId) continue;
      const text = tagText(project, o);
      const c = pg.connections.find((x) => x.from.objId === o.id || x.to.objId === o.id);
      const label = c?.label ?? '';
      if (!match(`${text} ${label}`)) continue;
      const k = o.target.deviceId + ':' + (o.target.portId ?? '');
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ key: 't' + o.id, title: text.replace(/^(TO|FROM) \(\S+\) /, ''), detail: `${label ? label + ' · ' : ''}as tagged on p.${pi + 1}`, target: { ...o.target } });
    }
  });
  return out.slice(0, 10);
}
