import type { Asset, PageSizeId } from '../model/types';
import { DEFAULT_SIGNAL_TYPES, OLD_DEFAULT_SIGNAL_TYPES } from '../model/defaults';

export interface Prefs {
  designerName: string;
  copyright: string;
  phone: string;
  email: string;
  logo: Asset | null;
  defaultPageSize: PageSizeId;
  gridSize: number;
  snap: boolean;
  showGrid: boolean;
  smartGuides: boolean;
  signalTypes: string[];
  backupsToKeep: number;
  /** What a line dragged from a port and let go on empty space ends in: a reference tag or an open end. */
  looseEnd: 'tag' | 'open';
  /** App colours: light (default) or dark (the page is shown dark too; prints and PDFs stay black on white). */
  theme: 'light' | 'dark';
}

const KEY = 'schema.prefs.v1';

export const DEFAULT_PREFS: Prefs = {
  designerName: '',
  copyright: '',
  phone: '',
  email: '',
  logo: null,
  defaultPageSize: 'tabloid',
  gridSize: 9,
  snap: true,
  showGrid: true,
  smartGuides: true,
  signalTypes: DEFAULT_SIGNAL_TYPES,
  backupsToKeep: 20,
  looseEnd: 'tag',
  theme: 'light',
};

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p: Prefs = { ...DEFAULT_PREFS, ...JSON.parse(raw) };
      // Untouched old default list → the new defaults.
      if (p.signalTypes.join('|') === OLD_DEFAULT_SIGNAL_TYPES.join('|')) p.signalTypes = DEFAULT_SIGNAL_TYPES;
      return p;
    }
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_PREFS };
}

export function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch (e) {
    console.warn('Could not save preferences', e);
  }
}

/** Put the app's colour theme on the document (CSS: :root[data-theme='dark']). */
export function applyTheme(theme: Prefs['theme']) {
  document.documentElement.dataset.theme = theme;
}
