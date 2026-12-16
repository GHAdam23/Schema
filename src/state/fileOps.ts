import type { Project } from '../model/types';
import { repairSameTagPairs } from './actions';
import { newProject } from '../model/project';
import { deserializeProject, serializeProject } from '../io/projectFile';
import { download, fsaSupported, saveAs, SCHEMA_TYPES, writeHandle } from '../io/files';
import { idbGet, idbSet } from '../io/idb';
import { exportPdf } from '../render/pdfExport';
import { currentPage, getState, replaceProject, setState, subscribe, toast, updateProject } from './store';
import { importMediaFile } from '../io/importMedia';
import { addImage, equipmentListCsv } from './actions';
import { cableListCsv } from '../model/cableList';
import { drawingArea } from '../model/pageSize';

// ---------------------------------------------------------------------------------------------
// New / open / save

function confirmDiscard(): boolean {
  return !getState().dirty || confirm('Discard unsaved changes to the current project?');
}

export function newProjectCmd() {
  if (!confirmDiscard()) return;
  replaceProject(newProject(getState().prefs), null, '');
  setState({ mode: 'edit' });
}

/** Switch between editing and viewing (read-only, interactive). */
export function setMode(mode: 'edit' | 'view') {
  const s = getState();
  if (s.mode === mode) return;
  setState({ mode, tool: 'select', selectedPorts: [], selection: mode === 'view' ? [] : s.selection });
  void writeAutosave();
}

export async function openProjectCmd() {
  if (!confirmDiscard()) return;
  try {
    if (fsaSupported()) {
      const [h] = await window.showOpenFilePicker!({ types: SCHEMA_TYPES });
      const f = await h.getFile();
      const p = deserializeProject(new Uint8Array(await f.arrayBuffer()));
      replaceProject(p, h, f.name);
      repairSameTagPairs();
      // A project opened from a file starts in View mode (switch to Edit to change it).
      setState({ dirty: false, savedAt: f.lastModified ? new Date(f.lastModified).toISOString() : null, mode: 'view' });
      // Ask for write access now, so changes are saved into the file as you work.
      await connectFile(true);
    } else {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = '.schema';
      inp.onchange = async () => {
        const f = inp.files?.[0];
        if (!f) return;
        replaceProject(deserializeProject(new Uint8Array(await f.arrayBuffer())), null, f.name);
        repairSameTagPairs();
        setState({ mode: 'view' });
      };
      inp.click();
      return;
    }
    toast('Project opened in View mode — click a cable to follow it, double-click a tag to go to its other end. Edit (top left) to make changes.', 'info', 7000);
  } catch (e) {
    if ((e as DOMException).name !== 'AbortError') toast('Could not open project: ' + (e as Error).message, 'error', 6000);
  }
}

function stampModified() {
  updateProject((d) => {
    d.info.modified = new Date().toISOString();
  }, false);
}

function suggestedName() {
  const s = getState();
  return s.fileName || (s.project.info.name || 'Untitled').replace(/[\\/:*?"<>|]+/g, '_') + '.schema';
}

export async function saveCmd(forceAs = false) {
  const s = getState();
  try {
    stampModified();
    const bytes = serializeProject(getState().project);
    const blob = new Blob([bytes as BlobPart], { type: 'application/x-schema' });
    let handle = forceAs ? null : s.fileHandle;
    if (handle && handle.requestPermission) {
      const perm = await handle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') handle = null;
    }
    if (handle) {
      await writeHandle(handle, blob);
    } else {
      handle = await saveAs(blob, suggestedName(), SCHEMA_TYPES);
    }
    setState({ fileHandle: handle, fileName: handle?.name ?? suggestedName(), dirty: false, fileWritable: !!handle, savedAt: handle ? new Date().toISOString() : getState().savedAt });
    await addBackup('save');
    await writeAutosave();
    toast('Saved.');
  } catch (e) {
    if ((e as DOMException).name !== 'AbortError') toast('Save failed: ' + (e as Error).message, 'error', 6000);
  }
}

export async function exportPdfCmd(pageIndices: number[]) {
  try {
    const bytes = await exportPdf(getState().project, pageIndices);
    const name = (getState().project.info.name || 'Schema').replace(/[\\/:*?"<>|]+/g, '_') + '.pdf';
    const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
    await saveAs(blob, name, [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }]);
  } catch (e) {
    if ((e as DOMException).name !== 'AbortError') {
      console.error(e);
      toast('PDF export failed: ' + (e as Error).message, 'error', 6000);
    }
  }
}

/** Import images / PDF pages / SVGs onto the current page (at a point, else the pointer or the centre). */
export async function importMedia(files: File[], at?: { x: number; y: number }) {
  const s = getState();
  const area = drawingArea(s.project, currentPage(s));
  const p = s.pointer;
  let pos = at ?? (p && p.x > area.x && p.x < area.x + area.w && p.y > area.y && p.y < area.y + area.h ? p : { x: area.x + area.w / 3, y: area.y + area.h / 3 });
  for (const f of files) {
    try {
      const r = await importMediaFile(f);
      addImage(r.asset, Math.round(pos.x), Math.round(pos.y), r.name);
      pos = { x: pos.x + 18, y: pos.y + 18 };
      if (r.warnings.length) toast(`${r.name}: ${r.warnings.join(' ')}`, 'warn', 8000);
    } catch (e) {
      if ((e as DOMException).name !== 'AbortError') toast(`Could not import ${f.name}: ${(e as Error).message}`, 'error', 7000);
    }
  }
}

export async function exportEquipmentListCmd() {
  const s = getState();
  if (!Object.keys(s.project.devices).length && !s.project.pages.some((p) => p.objects.some((o) => o.kind === 'rack'))) {
    toast('No devices in this project yet.', 'warn');
    return;
  }
  const blob = new Blob(['\ufeff' + equipmentListCsv(s.project)], { type: 'text/csv' });
  const name = (s.project.info.name || 'Schema').replace(/[\\/:*?"<>|]+/g, '_') + ' - Equipment list.csv';
  try {
    await saveAs(blob, name, [{ description: 'CSV', accept: { 'text/csv': ['.csv'] } }]);
  } catch (e) {
    if ((e as DOMException).name !== 'AbortError') toast('Export failed: ' + (e as Error).message, 'error', 6000);
  }
}

export async function exportCableListCmd() {
  const s = getState();
  if (!s.project.pages.some((p) => p.connections.length)) {
    toast('No lines in this project yet.', 'warn');
    return;
  }
  const blob = new Blob(['\ufeff' + cableListCsv(s.project)], { type: 'text/csv' });
  const name = (s.project.info.name || 'Schema').replace(/[\\/:*?"<>|]+/g, '_') + ' - Cable list.csv';
  try {
    await saveAs(blob, name, [{ description: 'CSV', accept: { 'text/csv': ['.csv'] } }]);
  } catch (e) {
    if ((e as DOMException).name !== 'AbortError') toast('Export failed: ' + (e as Error).message, 'error', 6000);
  }
}

// ---------------------------------------------------------------------------------------------
// Autosave + rolling backups (IndexedDB)

interface AutosaveRecord {
  project: Project;
  fileName: string;
  handle: FileSystemFileHandle | null;
  dirty: boolean;
  savedAt?: string | null;
  at: string;
  mode?: 'edit' | 'view';
}

export interface BackupRecord {
  at: string;
  reason: 'auto' | 'save';
  name: string;
  fileName: string;
  bytes: Uint8Array;
}

const AUTOSAVE_KEY = 'autosave.v1';
const BACKUPS_KEY = 'backups.v1';
const BACKUP_INTERVAL_MS = 5 * 60 * 1000;

async function writeAutosave() {
  const s = getState();
  const rec: AutosaveRecord = { project: s.project, fileName: s.fileName, handle: s.fileHandle, dirty: s.dirty, savedAt: s.savedAt, at: new Date().toISOString(), mode: s.mode };
  try {
    await idbSet(AUTOSAVE_KEY, rec);
  } catch (e) {
    // Handles are not always cloneable (e.g. in some embedded contexts); retry without.
    await idbSet(AUTOSAVE_KEY, { ...rec, handle: null });
    void e;
  }
}

export async function listBackups(): Promise<BackupRecord[]> {
  return (await idbGet<BackupRecord[]>(BACKUPS_KEY)) ?? [];
}

async function addBackup(reason: BackupRecord['reason']) {
  const s = getState();
  const list = await listBackups();
  const rec: BackupRecord = {
    at: new Date().toISOString(),
    reason,
    name: s.project.info.name,
    fileName: s.fileName,
    bytes: serializeProject(s.project),
  };
  const keep = Math.max(1, s.prefs.backupsToKeep);
  await idbSet(BACKUPS_KEY, [rec, ...list].slice(0, keep));
}

export function restoreBackup(b: BackupRecord) {
  if (!confirmDiscard()) return;
  replaceProject(deserializeProject(b.bytes), null, '');
  repairSameTagPairs();
  setState({ dirty: true, mode: 'edit' });
  toast(`Restored backup from ${new Date(b.at).toLocaleString()}. Use Save As to keep it.`);
}

export function downloadBackup(b: BackupRecord) {
  download(new Blob([b.bytes as BlobPart]), (b.name || 'backup') + ' ' + b.at.replace(/[:.]/g, '-') + '.schema');
}

let lastBackupAt = 0;
let autosaveTimer: number | undefined;
let fileTimer: number | undefined;

export async function initAutosave() {
  // Restore the last session.
  try {
    const rec = await idbGet<AutosaveRecord>(AUTOSAVE_KEY);
    if (rec?.project) {
      replaceProject(rec.project, rec.handle ?? null, rec.fileName ?? '');
      repairSameTagPairs();
      setState({ dirty: rec.dirty, savedAt: rec.savedAt ?? null, mode: rec.mode ?? 'edit' });
      await connectFile(false);
    }
    const backups = await listBackups();
    if (backups[0]) lastBackupAt = new Date(backups[0].at).getTime();
  } catch (e) {
    console.warn('Autosave restore failed', e);
  }
  let lastRev = getState().revision;
  subscribe(() => {
    const s = getState();
    if (s.revision === lastRev) return;
    lastRev = s.revision;
    clearTimeout(autosaveTimer);
    autosaveTimer = window.setTimeout(async () => {
      await writeAutosave();
      if (Date.now() - lastBackupAt > BACKUP_INTERVAL_MS && getState().dirty) {
        lastBackupAt = Date.now();
        await addBackup('auto');
      }
    }, 1500);
    if (s.fileHandle && s.fileWritable && s.dirty) scheduleFileWrite();
  });
}

/**
 * Check (or, from a click, ask for) permission to write the open file. With it, every change is
 * saved into the file a moment later; without it the work is only in the browser.
 */
export async function connectFile(ask: boolean): Promise<boolean> {
  const h = getState().fileHandle;
  if (!h) return false;
  try {
    let perm = h.queryPermission ? await h.queryPermission({ mode: 'readwrite' }) : 'granted';
    if (perm !== 'granted' && ask && h.requestPermission) perm = await h.requestPermission({ mode: 'readwrite' });
    const ok = perm === 'granted';
    setState({ fileWritable: ok });
    if (ok && getState().dirty) scheduleFileWrite(0);
    return ok;
  } catch {
    setState({ fileWritable: false });
    return false;
  }
}

/** The status indicator was clicked: reconnect the file, or save the project to a file. */
export async function syncFileCmd() {
  const s = getState();
  if (s.fileHandle && (await connectFile(true))) return;
  await saveCmd(!s.fileHandle);
}

function scheduleFileWrite(ms = 2000) {
  clearTimeout(fileTimer);
  fileTimer = window.setTimeout(async () => {
    const st = getState();
    if (!st.fileHandle || !st.fileWritable || !st.dirty) return;
    const rev = st.revision;
    try {
      await writeHandle(st.fileHandle, new Blob([serializeProject(st.project) as BlobPart], { type: 'application/x-schema' }));
      // Only clean if nothing changed while writing.
      setState({ dirty: getState().revision !== rev, savedAt: new Date().toISOString() });
      if (getState().dirty) scheduleFileWrite();
      void writeAutosave();
    } catch (e) {
      console.warn('Autosave to file failed', e);
      setState({ fileWritable: false });
      toast('Could not save into ' + st.fileName + ' — the project is only in the browser. Click the red status to save again.', 'error', 7000);
    }
  }, ms);
}

/** File → Open demo project: an example project showing how one can be laid out (opens in View mode). */
export async function openDemoCmd() {
  if (!confirmDiscard()) return;
  try {
    const { buildDemoProject } = await import('./demoProject');
    buildDemoProject();
    setState({ mode: 'view', dirty: false });
    toast('Demo project opened in View mode: click a cable to follow it, double-click a tag to jump to its other end. Switch to Edit to look at how it’s built.', 'info', 9000);
  } catch (e) {
    console.error(e);
    toast('Could not build the demo project: ' + (e as Error).message, 'error', 6000);
  }
}
