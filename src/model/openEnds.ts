// An open end's stub grows so the line's label fits: when a line to an open end gets a label
// (or a longer one) the open end moves outward along the line, never inward.
import type { BlockObj, Project, TagObj } from './types';
import { isPortEndpoint } from './types';
import { portAnchor } from './blockGeometry';
import { labelGapWidth } from './routing';
import { openEndSize } from './tags';
import { textSizesFor } from './textSizes';

/** Room left either side of the label on a stub. */
const MARGIN = 12;

export function fitOpenEnds(project: Project, prev: Project) {
  const prevLabels = new Map<string, string>();
  for (const p of prev.pages) for (const c of p.connections) prevLabels.set(c.id, c.label);
  for (const page of project.pages) {
    for (const c of page.connections) {
      if (!c.label || c.labelEnds || c.bends) continue;
      const was = prevLabels.get(c.id);
      if (was !== undefined && was.length >= c.label.length) continue;
      for (const [a, b] of [
        [c.from, c.to],
        [c.to, c.from],
      ] as const) {
        if (!isPortEndpoint(a) || isPortEndpoint(b)) continue;
        const tag = page.objects.find((o) => o.id === b.objId) as TagObj | undefined;
        const blk = page.objects.find((o) => o.id === a.objId) as BlockObj | undefined;
        if (tag?.kind !== 'tag' || !tag.open || blk?.kind !== 'block') continue;
        const an = portAnchor(project, blk, a.portId);
        if (!an) continue;
        const sz = openEndSize(tag);
        if (Math.abs(tag.y + sz.h / 2 - an.y) > 0.5) continue; // not level: leave it alone
        const attachX = tag.x + b.fx * sz.w;
        const len = (attachX - an.x) * an.dir[0];
        if (len <= 0) continue;
        const need = labelGapWidth(c.label, textSizesFor(project, page).line) + MARGIN * 2;
        if (len < need) tag.x += (need - len) * an.dir[0];
      }
    }
  }
}
