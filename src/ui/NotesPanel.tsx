// Project notes / punch list: the popup to write one (Ctrl+N) and the Notes window.
import { useEffect, useRef, useState } from 'react';
import { getState, setState, toast, useStore } from '../state/store';
import { Modal } from './Dialogs';
import { addNote, deleteNote, editNote, moveNote, noteMarkers, notesText, refText, revealRef, setNoteDone, startNote } from '../state/notes';
import type { Note, NoteRef, Page, Project } from '../model/types';
import type { ResolvedRoute } from '../model/routing';

const close = () => setState({ modal: null });

function RefChips({ project, refs }: { project: Project; refs: NoteRef[] }) {
  return (
    <span className="note-refs">
      {refs.map((r, i) => {
        const t = refText(project, r);
        return (
          <button
            key={i}
            className={'note-ref' + (t.missing ? ' missing' : '')}
            disabled={t.missing && !t.page}
            title={t.missing ? 'This is no longer in the project' : 'Go to it'}
            onClick={(e) => {
              e.stopPropagation();
              revealRef(r);
            }}
          >
            {t.page ? `p.${t.page} ` : ''}
            {t.text}
          </button>
        );
      })}
    </span>
  );
}

/** The popup for a new note about what's selected. */
export function AddNoteDialog({ refs }: { refs: NoteRef[] }) {
  const project = useStore((s) => s.project);
  const [text, setText] = useState('');
  const save = () => {
    if (!text.trim()) return;
    close();
    addNote(text, refs);
  };
  return (
    <Modal
      title="New note"
      buttons={
        <>
          <span className="muted small">Enter adds it · Shift+Enter for a new line</span>
          <div className="spacer" />
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={!text.trim()} onClick={save}>
            Add note
          </button>
        </>
      }
    >
      <div className="form">
        <div className="small">
          <span className="muted">About: </span>
          <RefChips project={project} refs={refs} />
        </div>
        <textarea
          className="note-input"
          autoFocus
          rows={4}
          placeholder="e.g. Confirm cable length with the installer"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              save();
            }
          }}
        />
      </div>
    </Modal>
  );
}

function NoteRow({ project, note, index, onDragStart, onDropAt, dropOver }: { project: Project; note: Note; index: number; onDragStart: (i: number) => void; onDropAt: (i: number) => void; dropOver: boolean }) {
  const [editing, setEditing] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editing && ref.current) {
      ref.current.focus();
      ref.current.select();
    }
  }, [editing]);
  return (
    <div
      className={'note-row' + (note.done ? ' done' : '') + (dropOver ? ' dropover' : '')}
      onDragOver={(e) => {
        e.preventDefault();
        onDropAt(-1 - index);
      }}
      onDrop={(e) => {
        e.preventDefault();
        onDropAt(index);
      }}
    >
      <span
        className="note-grip"
        draggable
        title="Drag to reorder"
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(index));
          onDragStart(index);
        }}
      >
        ⋮⋮
      </span>
      <input type="checkbox" checked={!!note.done} title={note.done ? 'Mark as not done' : 'Mark as done (moves to the bottom)'} onChange={(e) => setNoteDone(note.id, e.target.checked)} />
      <div className="note-body">
        {editing ? (
          <textarea
            ref={ref}
            className="note-input"
            defaultValue={note.text}
            rows={Math.min(6, note.text.split('\n').length + 1)}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v) editNote(note.id, v);
              setEditing(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                (e.target as HTMLTextAreaElement).blur();
              }
              if (e.key === 'Escape') {
                e.stopPropagation();
                (e.target as HTMLTextAreaElement).value = note.text;
                (e.target as HTMLTextAreaElement).blur();
              }
            }}
          />
        ) : (
          <div className="note-text" title="Click to edit" onClick={() => setEditing(true)}>
            {note.text}
          </div>
        )}
        <RefChips project={project} refs={note.refs} />
      </div>
      <button
        className="note-act"
        title="Copy this note"
        onClick={() => void navigator.clipboard.writeText(notesText(project, [note])).then(() => toast('Note copied.', 'info'))}
      >
        ⧉
      </button>
      <button
        className="note-act"
        title="Delete this note"
        onClick={() => {
          deleteNote(note.id);
          toast('Note deleted — Undo (Ctrl+Z) brings it back.', 'info');
        }}
      >
        ✕
      </button>
    </div>
  );
}

/** The Notes window: the project's punch list. */
export function NotesPanel({ onClose }: { onClose: () => void }) {
  const project = useStore((s) => s.project);
  const notes = project.notes ?? [];
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [hideDone, setHideDone] = useState(false);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !getState().modal && !(e.target as HTMLElement).closest?.('textarea, input') && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  const open = notes.filter((n) => !n.done).length;
  const copyAll = () => {
    const list = hideDone ? notes.filter((n) => !n.done) : notes;
    if (!list.length) return;
    void navigator.clipboard.writeText(notesText(project, list)).then(() => toast(`${list.length === 1 ? 'Note' : `${list.length} notes`} copied — paste into an email or a spreadsheet.`, 'info'));
  };
  return (
    <div className="find-panel notes-panel">
      <div className="find-head">
        <b className="loose-title">Notes</b>
        <span className="muted small">
          {open} open{notes.length > open ? ` · ${notes.length - open} done` : ''}
        </span>
        <div className="spacer" />
        {notes.length > open && (
          <label className="small" title="Hide the ticked notes">
            <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} /> Hide done
          </label>
        )}
        <button title="Add a note about what's selected (Ctrl+Alt+N)" onClick={startNote}>
          + Note
        </button>
        <button title="Copy the list as text" disabled={!notes.length} onClick={copyAll}>
          Copy
        </button>
        <button title="Close (Esc)" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="find-results" onDragEnd={() => (setDrag(null), setOver(null))}>
        {!notes.length && (
          <div className="empty">
            No notes yet. Select something on the page (a block, a port, a line, a tag…) and press <b>Ctrl+Alt+N</b> (⌘⌥N on a Mac), or use <b>+ Note</b>.
          </div>
        )}
        {notes.map((n, i) =>
          hideDone && n.done ? null : (
            <NoteRow
              key={n.id}
              project={project}
              note={n}
              index={i}
              dropOver={drag !== null && over === i && drag !== i}
              onDragStart={setDrag}
              onDropAt={(at) => {
                if (at < 0) return setOver(-1 - at);
                if (drag !== null) moveNote(drag, at);
                setDrag(null);
                setOver(null);
              }}
            />
          ),
        )}
      </div>
    </div>
  );
}

/** Note markers on the canvas (screen only — never printed): a small note icon on each noted thing. */
export function NoteMarkers({ project, page, routes, z }: { project: Project; page: Page; routes: Map<string, ResolvedRoute>; z: number }) {
  const marks = noteMarkers(project, page, routes);
  if (!marks.length) return null;
  const s = 11 / z; // constant size on screen
  return (
    <g className="note-markers">
      {marks.map((m) => (
        <g key={m.key} data-hit="note" data-key={m.key} transform={`translate(${m.x} ${m.y})`} style={{ cursor: 'pointer' }}>
          <title>{m.noteIds.length === 1 ? 'Note — click to read it' : `${m.noteIds.length} notes — click to read them`}</title>
          <path d={`M${-s / 2} ${-s / 2} h${s} v${s * 0.65} l${-s * 0.35} ${s * 0.35} h${-s * 0.65} Z`} fill="#fde047" stroke="#a16207" strokeWidth={0.9 / z} />
          <path d={`M${s / 2} ${s * 0.15} h${-s * 0.35} v${s * 0.35}`} fill="none" stroke="#a16207" strokeWidth={0.9 / z} />
          {m.noteIds.length > 1 ? (
            <text x={0} y={s * 0.1} fontSize={s * 0.62} fontWeight={700} textAnchor="middle" fill="#713f12" style={{ pointerEvents: 'none' }}>
              {m.noteIds.length}
            </text>
          ) : (
            <path d={`M${-s * 0.3} ${-s * 0.2} h${s * 0.6} M${-s * 0.3} ${s * 0.05} h${s * 0.45}`} stroke="#a16207" strokeWidth={0.8 / z} />
          )}
        </g>
      ))}
    </g>
  );
}

/** The little popup a note marker opens: its notes, tick / edit in place, open the Notes window. */
export function NotePopup({ at, noteIds, onClose }: { at: { x: number; y: number }; noteIds: string[]; onClose: () => void }) {
  const project = useStore((s) => s.project);
  const notes = (project.notes ?? []).filter((n) => noteIds.includes(n.id));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', esc);
    };
  }, [onClose]);
  if (!notes.length) return null;
  return (
    <div className="note-popup" ref={ref} style={{ left: Math.min(at.x, window.innerWidth - 320), top: Math.min(at.y + 8, window.innerHeight - 220) }}>
      {notes.map((n) => (
        <div key={n.id} className={'note-pop-row' + (n.done ? ' done' : '')}>
          <input type="checkbox" checked={!!n.done} title="Mark as done" onChange={(e) => setNoteDone(n.id, e.target.checked)} />
          <div className="note-text">{n.text}</div>
        </div>
      ))}
      <div className="note-pop-foot">
        <button
          onClick={() => {
            onClose();
            window.dispatchEvent(new CustomEvent('schema:notes', { detail: 'open' }));
          }}
        >
          Open Notes
        </button>
      </div>
    </div>
  );
}
