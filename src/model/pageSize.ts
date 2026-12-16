// Page dimensions: a printed sheet (preset or custom) or an endless page that grows with its drawing.
import type { Page, Project } from './types';
import { PAGE_MARGIN, PAGE_SIZES } from './defaults';
import { objBounds } from './geom';

/** The smallest an infinite page gets, and the room kept right of / below its drawing. */
const INFINITE_MIN = { w: 1224, h: 792 };
const INFINITE_ROOM = 360;
export const CUSTOM_MIN_IN = 4;
export const CUSTOM_MAX_IN = 200;

const extentCache = new WeakMap<Page, { w: number; h: number }>();

/** Width / height of the page in points. An infinite page reaches past its drawing (right and down). */
export function pageDims(project: Project, page: Page): { w: number; h: number } {
  if (page.size === 'custom') return page.customSize ?? { w: PAGE_SIZES.tabloid.w, h: PAGE_SIZES.tabloid.h };
  if (page.size === 'infinite') {
    let d = extentCache.get(page);
    if (!d) {
      let w = INFINITE_MIN.w;
      let h = INFINITE_MIN.h;
      for (const o of page.objects) {
        const b = objBounds(project, o);
        w = Math.max(w, b.x + b.w + INFINITE_ROOM);
        h = Math.max(h, b.y + b.h + INFINITE_ROOM);
      }
      // Grow in steps, so the page doesn't creep with every nudge.
      d = { w: Math.ceil(w / 360) * 360, h: Math.ceil(h / 360) * 360 };
      extentCache.set(page, d);
    }
    return d;
  }
  return PAGE_SIZES[page.size] ?? PAGE_SIZES.tabloid;
}

export function isInfinite(page: Page) {
  return page.size === 'infinite';
}

/** Width of the title block column (none on an infinite page). */
export function titleBlockWidth(page: Page) {
  if (page.size === 'infinite') return 0;
  if (page.size === 'letter' || page.size === 'a4') return 108;
  if (page.size === 'custom') {
    const w = page.customSize?.w ?? 1224;
    return w < 900 ? 108 : 132;
  }
  return 132;
}

/** Drawing area: left of the title block, inside the margins (the whole page when infinite). */
export function drawingArea(project: Project, page: Page) {
  const p = pageDims(project, page);
  if (page.size === 'infinite') return { x: 0, y: 0, w: p.w, h: p.h };
  return { x: PAGE_MARGIN, y: PAGE_MARGIN, w: p.w - PAGE_MARGIN * 2 - titleBlockWidth(page), h: p.h - PAGE_MARGIN * 2 };
}

/** Rectangle of the title block column on a page (zero width on an infinite page). */
export function titleBlockRect(project: Project, page: Page) {
  const P = pageDims(project, page);
  const m = PAGE_MARGIN;
  const w = titleBlockWidth(page);
  return { x: P.w - m - w, y: m, w, h: P.h - 2 * m };
}

export const PT_PER_IN = 72;
