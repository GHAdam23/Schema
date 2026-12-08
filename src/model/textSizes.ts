// Default text sizes, set for the whole project and optionally overridden per page:
// line (connector) labels, block text (port rows; header/footer keep their proportion) and
// newly added text (text boxes, rectangles, shapes — each can still be changed afterwards).
import type { Page, Project, TextSizes } from './types';
import { BLK } from './blockGeometry';

/** New projects. */
export const DEFAULT_TEXT_SIZES: TextSizes = { line: 9, block: 9, text: 9 };
/** Projects saved before the setting existed keep their look. */
export const LEGACY_TEXT_SIZES: TextSizes = { line: 6.5, block: 6.5, text: 9 };

export function projectTextSizes(project: Project): TextSizes {
  return { ...LEGACY_TEXT_SIZES, ...project.textSizes };
}

export function textSizesFor(project: Project, page: Page | undefined): TextSizes {
  return { ...projectTextSizes(project), ...page?.textSizes };
}

/** Block scale whose port text is the page's block text size (the "100%" block). */
export function baseBlockScale(project: Project, page: Page | undefined) {
  return textSizesFor(project, page).block / BLK.portSize;
}
