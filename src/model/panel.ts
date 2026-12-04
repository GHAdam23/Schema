// Patch panel physical rules: which connectors are round, how many rows fit in one rack unit.
import type { BlockDef } from './types';

/** Round connector types (circular cut-outs); everything else (RJ45, keystone, …) is rectangular. */
export function roundConnector(connector: string) {
  return /xlr|bnc|speakon|ethercon|opticalcon|d-?series|d ?size|trs|1\/4|circ|round|f-?type|rca|lemo/i.test(connector);
}

/** Small round connectors (BNC, RCA, F, LEMO): smaller cut-outs, two rows per U like RJ45. */
export function smallConnector(connector: string) {
  return /bnc|rca|f-?type|lemo/i.test(connector);
}

/** Rows of ports that physically fit in 1U: one row of XLR-size connectors, two of RJ45-size. */
export function panelRowsPerU(connector: string) {
  return roundConnector(connector) && !smallConnector(connector) ? 1 : 2;
}

/** Smallest rack height (U) that holds a panel's grid. */
export function panelMinRu(def: BlockDef) {
  if (!def.panel) return 1;
  return Math.max(1, Math.ceil(def.panel.rows / panelRowsPerU(def.left[0]?.connector ?? '')));
}
