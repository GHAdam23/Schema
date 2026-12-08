// Orthogonal connection routing.
//
// A route is stored as a list of alternating bend coordinates. Starting at the start anchor and
// moving along the start's exit axis, each coordinate says where the current segment ends
// (an x for a horizontal segment, a y for a vertical one); the axis then flips. After the last
// bend the path is completed with at most two more segments to reach the end anchor. Because
// the end segments always stretch to the anchors, lines stay attached when objects move while
// keeping the user's adjusted middle segments.

import { textSizesFor } from './textSizes';
import type { BlockObj, Bundle, Connection, Endpoint, Page, Project } from './types';
import { isPortEndpoint } from './types';
import { portAnchor } from './blockGeometry';
import { fromLocal, localBox, objBounds, rotatePt, rotOf, type Pt, type Rect } from './geom';
import { measureText } from '../text/fonts';

export { objBounds };
export type { Pt, Rect };
export type Axis = 'h' | 'v';
/** Line label size in projects from before text sizes were a setting (see textSizes.ts). */
export const LABEL_SIZE = 6.5;

export interface Anchor extends Pt {
  /** Outward direction from the object. */
  dx: number;
  dy: number;
}

export const STUB = 12;

export function resolveEndpoint(project: Project, page: Page, e: Endpoint): Anchor | null {
  const obj = page.objects.find((o) => o.id === e.objId);
  if (!obj) return null;
  if (isPortEndpoint(e)) {
    if (obj.kind !== 'block') return null;
    const a = portAnchor(project, obj as BlockObj, e.portId);
    if (!a) return null;
    return { x: a.x, y: a.y, dx: a.dir[0], dy: a.dir[1] };
  }
  const b = localBox(project, obj);
  // Lines spread along the side (shape option): this line's own place on it.
  const sp = 'stagger' in obj && obj.stagger ? staggered(project, page).get(e) : undefined;
  const p = fromLocal(project, obj, { x: b.x + (sp?.fx ?? e.fx) * b.w, y: b.y + (sp?.fy ?? e.fy) * b.h });
  // Outward direction: nearest side, rotated with the shape and snapped to the nearest axis.
  const d = [
    { d: e.fx, dx: -1, dy: 0 },
    { d: 1 - e.fx, dx: 1, dy: 0 },
    { d: e.fy, dx: 0, dy: -1 },
    { d: 1 - e.fy, dx: 0, dy: 1 },
  ].sort((a, b) => a.d - b.d)[0];
  const n = rotatePt({ x: d.dx, y: d.dy }, { x: 0, y: 0 }, rotOf(obj));
  const horiz = Math.abs(n.x) >= Math.abs(n.y);
  return { x: p.x, y: p.y, dx: horiz ? Math.sign(n.x) : 0, dy: horiz ? 0 : Math.sign(n.y) };
}

/** Which side centre an endpoint sits on (L / R / T / B), or null. */
function sideOf(e: { fx: number; fy: number }): 'L' | 'R' | 'T' | 'B' | null {
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;
  if (near(e.fy, 0.5) && near(e.fx, 0)) return 'L';
  if (near(e.fy, 0.5) && near(e.fx, 1)) return 'R';
  if (near(e.fx, 0.5) && near(e.fy, 0)) return 'T';
  if (near(e.fx, 0.5) && near(e.fy, 1)) return 'B';
  return null;
}

const staggerCache = new WeakMap<Page, { project: Project; map: Map<Endpoint, { fx: number; fy: number }> }>();

/**
 * Shapes with `stagger`: the lines on each side centre spread evenly along that side, ordered by
 * where their other ends are (so they don't cross). Keyed by the endpoint objects of the page.
 */
function staggered(project: Project, page: Page) {
  const hit = staggerCache.get(page);
  if (hit && hit.project === project) return hit.map;
  const map = new Map<Endpoint, { fx: number; fy: number }>();
  const groups = new Map<string, { e: Endpoint & { fx: number; fy: number }; key: number }[]>();
  const ids = new Set(page.objects.filter((o) => 'stagger' in o && o.stagger).map((o) => o.id));
  const along = (other: Endpoint, vertical: boolean) => {
    const o = page.objects.find((x) => x.id === other.objId);
    if (!o) return 0;
    if (isPortEndpoint(other) && o.kind === 'block') {
      const a = portAnchor(project, o as BlockObj, other.portId);
      if (a) return vertical ? a.y : a.x;
    }
    const b = localBox(project, o);
    return vertical ? b.y + b.h / 2 : b.x + b.w / 2;
  };
  if (ids.size)
    for (const c of page.connections)
      for (const [e, other] of [
        [c.from, c.to],
        [c.to, c.from],
      ] as const) {
        if (!ids.has(e.objId) || isPortEndpoint(e)) continue;
        const side = sideOf(e);
        if (!side) continue;
        const k = e.objId + side;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k)!.push({ e, key: along(other, side === 'L' || side === 'R') });
      }
  const labelSize = textSizesFor(project, page).line;
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.key - b.key);
    const n = list.length;
    const e0 = list[0].e;
    const vertical = sideOf(e0) === 'L' || sideOf(e0) === 'R';
    const o = page.objects.find((x) => x.id === e0.objId);
    const box = o ? localBox(project, o) : null;
    const len = box ? (vertical ? box.h : box.w) : 0;
    // Readable spacing: lines (and their labels) at least ~2.2 label heights apart, more than an
    // even split when the side is short — but the outer lines stay 20% in from the corners, so the
    // lines don't look like they're running along the shape's edge.
    const even = 1 / (n + 1);
    const want = len > 0 ? (labelSize * 2.2) / len : even;
    const maxGap = Math.max(0.6 / (n - 1), even);
    const gap = Math.min(Math.max(even, want), maxGap);
    list.forEach(({ e }, i) => {
      const f = 0.5 + (i - (n - 1) / 2) * gap;
      map.set(e, sideOf(e) === 'L' || sideOf(e) === 'R' ? { fx: e.fx, fy: f } : { fx: f, fy: e.fy });
    });
  }
  staggerCache.set(page, { project, map });
  return map;
}

export function axisOf(a: Anchor): Axis {
  return a.dx !== 0 ? 'h' : 'v';
}

/** Automatic bends for a pair of anchors. */
export function autoBends(s: Anchor, e: Anchor): number[] {
  const sa = axisOf(s);
  const ea = axisOf(e);
  if (sa !== ea) {
    // L-shape: one corner. Works when the corner is "ahead" of both anchors; otherwise add a jog.
    const cornerAhead =
      sa === 'h'
        ? (e.x - s.x) * s.dx >= 0 && (s.y - e.y) * e.dy >= 0
        : (e.y - s.y) * s.dy >= 0 && (s.x - e.x) * e.dx >= 0;
    if (cornerAhead) return [];
    if (sa === 'h') return [s.x + s.dx * STUB, e.y + e.dy * STUB];
    return [s.y + s.dy * STUB, e.x + e.dx * STUB];
  }
  if (sa === 'h') {
    const sx = s.x + s.dx * STUB;
    const ex = e.x + e.dx * STUB;
    if (s.dx === -e.dx) {
      // Facing each other, or wrapped around.
      if ((ex - sx) * s.dx >= 0) return [round((s.x + e.x) / 2)];
      return [sx, round((s.y + e.y) / 2), ex];
    }
    // Same direction: go out to the furthest point.
    return [s.dx > 0 ? Math.max(sx, ex) : Math.min(sx, ex)];
  }
  const sy = s.y + s.dy * STUB;
  const ey = e.y + e.dy * STUB;
  if (s.dy === -e.dy) {
    if ((ey - sy) * s.dy >= 0) return [round((s.y + e.y) / 2)];
    return [sy, round((s.x + e.x) / 2), ey];
  }
  return [s.dy > 0 ? Math.max(sy, ey) : Math.min(sy, ey)];
}

function round(v: number) {
  return Math.round(v * 2) / 2;
}

/** Check that a bend list's parity is compatible with the anchors' axes. */
export function bendsValid(bends: number[], s: Anchor, e: Anchor): boolean {
  // Start h: after an odd count the next axis is v, which completes in an h end segment.
  const flips = bends.length % 2;
  const nextAxis: Axis = (axisOf(s) === 'h') === (flips === 0) ? 'h' : 'v';
  // Completion: next axis v -> ends horizontally; next axis h -> ends vertically.
  const endAxis: Axis = nextAxis === 'v' ? 'h' : 'v';
  return endAxis === axisOf(e);
}

export function routePoints(s: Anchor, e: Anchor, bends: number[]): Pt[] {
  const pts: Pt[] = [{ x: s.x, y: s.y }];
  let axis: Axis = axisOf(s);
  let cur: Pt = { x: s.x, y: s.y };
  for (const c of bends) {
    cur = axis === 'h' ? { x: c, y: cur.y } : { x: cur.x, y: c };
    pts.push(cur);
    axis = axis === 'h' ? 'v' : 'h';
  }
  if (axis === 'v') {
    pts.push({ x: cur.x, y: e.y });
  } else {
    pts.push({ x: e.x, y: cur.y });
  }
  pts.push({ x: e.x, y: e.y });
  return simplify(pts);
}

/** Remove zero-length segments and merge collinear points. */
export function simplify(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 1e-6 && Math.abs(last.y - p.y) < 1e-6) continue;
    out.push(p);
  }
  for (let i = out.length - 2; i >= 1; i--) {
    const a = out[i - 1];
    const b = out[i];
    const c = out[i + 1];
    const col = (Math.abs(a.x - b.x) < 1e-6 && Math.abs(b.x - c.x) < 1e-6) || (Math.abs(a.y - b.y) < 1e-6 && Math.abs(b.y - c.y) < 1e-6);
    if (col) out.splice(i, 1);
  }
  return out;
}

export type Bezier = [Pt, Pt, Pt, Pt];

export interface ResolvedRoute {
  conn: Connection;
  s: Anchor;
  e: Anchor;
  bends: number[];
  /** Raw points including possibly zero-length segments (index-aligned with bends for editing). */
  raw: Pt[];
  pts: Pt[];
  /**
   * Curved line: the right-angle route smoothed into Bézier pieces through the middle of every
   * segment. `raw`/`bends` stay the right-angle route (its segments are what the handles drag);
   * `pts` is the flattened curve (hit-testing, labels); `ortho` the simplified right-angle points.
   */
  curve?: Bezier[];
  ortho?: Pt[];
  /** Line in a snake: the two short legs actually drawn (each starts at its block's port). */
  legs?: [Pt, Pt][];
  /** Snake trunk (keyed by the bundle id): the bars joining the legs, and the member lines. */
  trunk?: { bundle: Bundle; bars: [Pt, Pt][]; members: string[] };
  /** Font size of the line's label on this page (pt). */
  labelSize?: number;
  /** Length at the start / end of `pts` drawn on top of other lines from the same port (fan-out). */
  sharedStart?: number;
  sharedEnd?: number;
}

// ---------------------------------------------------------------------------------------------
// Curved lines

/**
 * Smooth a right-angle polyline: straight from the start to the middle of the first segment, then
 * at every corner a curve (control point at the corner) from one segment's middle to the next.
 * The curve follows the route — so it goes around what the route goes around — and passes
 * through the middle of every segment, where the segment handles sit.
 */
export function smoothRoute(pts: Pt[]): Bezier[] {
  const line = (a: Pt, b: Pt): Bezier => [a, { x: a.x + (b.x - a.x) / 3, y: a.y + (b.y - a.y) / 3 }, { x: a.x + ((b.x - a.x) * 2) / 3, y: a.y + ((b.y - a.y) * 2) / 3 }, b];
  if (pts.length < 3) return [line(pts[0], pts[pts.length - 1] ?? pts[0])];
  const mid = (a: Pt, b: Pt) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const ms = pts.slice(1).map((p, i) => mid(pts[i], p));
  const out: Bezier[] = [line(pts[0], ms[0])];
  for (let k = 1; k < pts.length - 1; k++) {
    const a = ms[k - 1];
    const c = pts[k];
    const b = ms[k];
    // Quadratic (a, c, b) as a cubic.
    out.push([a, { x: a.x + ((c.x - a.x) * 2) / 3, y: a.y + ((c.y - a.y) * 2) / 3 }, { x: b.x + ((c.x - b.x) * 2) / 3, y: b.y + ((c.y - b.y) * 2) / 3 }, b]);
  }
  out.push(line(ms[ms.length - 1], pts[pts.length - 1]));
  return out;
}

export function bezierAt(c: Bezier, t: number): Pt {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const d = 3 * u * t * t;
  const e = t * t * t;
  return { x: a * c[0].x + b * c[1].x + d * c[2].x + e * c[3].x, y: a * c[0].y + b * c[1].y + d * c[2].y + e * c[3].y };
}

/** Samples per Bézier piece. */
export const CURVE_SAMPLES = 16;

/** Flatten curve pieces: sample k (k ≥ 1) lies on piece ceil(k / N) - 1. */
export function sampleCurves(cs: Bezier[], n = CURVE_SAMPLES): Pt[] {
  const out: Pt[] = [cs[0][0]];
  for (const c of cs) for (let i = 1; i <= n; i++) out.push(bezierAt(c, i / n));
  return out;
}

/** Make a resolved right-angle route curved. */
function curveOf(r: ResolvedRoute): ResolvedRoute {
  const curve = smoothRoute(r.pts);
  return { ...r, ortho: r.pts, curve, pts: sampleCurves(curve) };
}

/** The part of a Bézier between parameters t0 and t1 (de Casteljau). */
export function subCurve(c: Bezier, t0: number, t1: number): Bezier {
  const split = (b: Bezier, t: number): [Bezier, Bezier] => {
    const l = (p: Pt, q: Pt) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    const p01 = l(b[0], b[1]);
    const p12 = l(b[1], b[2]);
    const p23 = l(b[2], b[3]);
    const p012 = l(p01, p12);
    const p123 = l(p12, p23);
    const m = l(p012, p123);
    return [
      [b[0], p01, p012, m],
      [m, p123, p23, b[3]],
    ];
  };
  const right = split(c, t0)[1];
  const t = t0 >= 1 ? 0 : (t1 - t0) / (1 - t0);
  return split(right, Math.min(1, Math.max(0, t)))[0];
}

/** Raw (unsimplified) points: index i..i+1 is segment i; segment k (1..bends.length) is controlled by bends[k-1]. */
export function rawPoints(s: Anchor, e: Anchor, bends: number[]): Pt[] {
  const pts: Pt[] = [{ x: s.x, y: s.y }];
  let axis: Axis = axisOf(s);
  let cur: Pt = { x: s.x, y: s.y };
  for (const c of bends) {
    cur = axis === 'h' ? { x: c, y: cur.y } : { x: cur.x, y: c };
    pts.push(cur);
    axis = axis === 'h' ? 'v' : 'h';
  }
  pts.push(axis === 'v' ? { x: cur.x, y: e.y } : { x: e.x, y: cur.y });
  pts.push({ x: e.x, y: e.y });
  return pts;
}

export function resolveRoute(project: Project, page: Page, conn: Connection, obstacles = pageObstacles(project, page)): ResolvedRoute | null {
  const s = resolveEndpoint(project, page, conn.from);
  const e = resolveEndpoint(project, page, conn.to);
  if (!s || !e) return null;
  const bends = conn.bends && bendsValid(conn.bends, s, e) ? conn.bends : autoRoute(s, e, obstacles);
  const raw = rawPoints(s, e, bends);
  const r: ResolvedRoute = { conn, s, e, bends, raw, pts: simplify(raw) };
  return conn.curved ? curveOf(r) : r;
}

// ---------------------------------------------------------------------------------------------
// Automatic routing around blocks

/** Objects on the page are obstacles for automatic routing (not drawn lines/arrows). */
export function pageObstacles(project: Project, page: Page): Rect[] {
  // Drawn lines/arrows are annotations, not obstacles (a diagonal arrow's bounds would block a lot).
  return page.objects.filter((o) => o.kind !== 'line').map((o) => objBounds(project, o));
}

/**
 * Vertical offset that would make a line perfectly straight (both ends horizontal, facing each
 * other, at the same height): `to.y - from.y`, or null if the line can't be straightened that way.
 */
export function straightenDelta(project: Project, page: Page, conn: Connection): number | null {
  const s = resolveEndpoint(project, page, conn.from);
  const e = resolveEndpoint(project, page, conn.to);
  if (!s || !e || axisOf(s) !== 'h' || axisOf(e) !== 'h') return null;
  if (conn.from.objId === conn.to.objId) return null;
  // Facing each other with room for a straight run.
  if (s.dx !== -e.dx || (e.x - s.x) * s.dx <= 0) return null;
  return e.y - s.y;
}

/** Does an orthogonal segment pass through the inside of a rectangle? (Touching the edge is fine.) */
function segCrosses(a: Pt, b: Pt, r: Rect, inset = 0.5) {
  const x0 = r.x + inset;
  const x1 = r.x + r.w - inset;
  const y0 = r.y + inset;
  const y1 = r.y + r.h - inset;
  if (Math.abs(a.y - b.y) < 1e-6) {
    return a.y > y0 && a.y < y1 && Math.max(Math.min(a.x, b.x), x0) < Math.min(Math.max(a.x, b.x), x1);
  }
  return a.x > x0 && a.x < x1 && Math.max(Math.min(a.y, b.y), y0) < Math.min(Math.max(a.y, b.y), y1);
}

const routeCache = new Map<string, number[]>();

/**
 * Automatic bends: the simple route when it is clear of blocks, otherwise the shortest
 * orthogonal path around them (with a penalty per bend). Falls back to the simple route.
 */
export function autoRoute(s: Anchor, e: Anchor, obstacles: Rect[]): number[] {
  const simple = autoBends(s, e);
  const pts = simplify(rawPoints(s, e, simple));
  // Shapes that enclose an end's anchor don't count (the end is inside them).
  const encloses = (r: Rect, p: Pt) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
  obstacles = obstacles.filter((r) => !encloses(r, s) && !encloses(r, e));
  const blocked = pts.some((p, i) => i > 0 && obstacles.some((r) => segCrosses(pts[i - 1], p, r)));
  if (!blocked) return simple;
  const key = [s.x, s.y, s.dx, s.dy, e.x, e.y, e.dx, e.dy].join(',') + '|' + obstacles.map((r) => `${r.x},${r.y},${r.w},${r.h}`).join(';');
  const hit = routeCache.get(key);
  if (hit) return hit;
  const found = searchRoute(s, e, obstacles) ?? simple;
  if (routeCache.size > 4000) routeCache.clear();
  routeCache.set(key, found);
  return found;
}

const PAD = 8;
const BEND_COST = 24;

function searchRoute(s: Anchor, e: Anchor, obstacles: Rect[]): number[] | null {
  const inside = (p: Pt, r: Rect) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
  // Stub out of each end: normally STUB, shortened when something sits closer than that.
  const stubFor = (a: Anchor) => {
    let len = STUB;
    for (const r of obstacles) {
      const p = { x: a.x + a.dx * len, y: a.y + a.dy * len };
      if (!inside(p, r)) continue;
      const gap = a.dx > 0 ? r.x - a.x : a.dx < 0 ? a.x - (r.x + r.w) : a.dy > 0 ? r.y - a.y : a.y - (r.y + r.h);
      if (gap > 0) len = Math.min(len, gap / 2);
    }
    return { x: a.x + a.dx * len, y: a.y + a.dy * len };
  };
  const S1 = stubFor(s);
  const E1 = stubFor(e);
  // Pad obstacles for clearance, but never so much that the padding swallows an end's stub.
  const outside = (p: Pt, r: Rect) => Math.max(r.x - p.x, p.x - (r.x + r.w), r.y - p.y, p.y - (r.y + r.h));
  const obs = obstacles
    .map((r) => {
      const room = Math.min(outside(S1, r), outside(E1, r));
      const pad = room > 0 ? Math.max(1, Math.min(PAD, room - 1)) : PAD;
      return { x: r.x - pad, y: r.y - pad, w: r.w + pad * 2, h: r.h + pad * 2 };
    })
    .filter((r) => !inside(S1, r) && !inside(E1, r));
  // Grid lines, deduplicated to 0.01 pt but keeping the exact first value of each (the stub
  // points come first), so the route starts and ends exactly level with fractional anchors
  // (scaled blocks) instead of with a tiny jog that reads as an extra bend.
  const key = (n: number) => Math.round(n * 100);
  const uniq = (v: number[]) => {
    const m = new Map<number, number>();
    for (const n of v) if (!m.has(key(n))) m.set(key(n), n);
    return [...m.values()].sort((a, b) => a - b);
  };
  const xs = uniq([S1.x, E1.x, (S1.x + E1.x) / 2, ...obs.flatMap((r) => [r.x, r.x + r.w])]);
  const ys = uniq([S1.y, E1.y, (S1.y + E1.y) / 2, ...obs.flatMap((r) => [r.y, r.y + r.h])]);
  const nx = xs.length;
  const ny = ys.length;
  const ok = new Uint8Array(nx * ny);
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++) ok[j * nx + i] = obs.some((r) => inside({ x: xs[i], y: ys[j] }, r)) ? 0 : 1;
  const si = xs.findIndex((v) => key(v) === key(S1.x));
  const sj = ys.findIndex((v) => key(v) === key(S1.y));
  const ei = xs.findIndex((v) => key(v) === key(E1.x));
  const ej = ys.findIndex((v) => key(v) === key(E1.y));
  if (si < 0 || sj < 0 || ei < 0 || ej < 0) return null;
  // Directions: 0 +x, 1 -x, 2 +y, 3 -y
  const DX = [1, -1, 0, 0];
  const DY = [0, 0, 1, -1];
  const dirOf = (dx: number, dy: number) => (dx > 0 ? 0 : dx < 0 ? 1 : dy > 0 ? 2 : 3);
  const startDir = dirOf(s.dx, s.dy);
  const endDir = dirOf(-e.dx, -e.dy);
  const N = nx * ny * 4;
  const g = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const h = (i: number, j: number) => Math.abs(xs[i] - xs[ei]) + Math.abs(ys[j] - ys[ej]);
  const heap: [number, number][] = [];
  const push = (f: number, st: number) => {
    heap.push([f, st]);
    let k = heap.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heap[p][0] <= heap[k][0]) break;
      [heap[p], heap[k]] = [heap[k], heap[p]];
      k = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = k * 2 + 1;
        const r = l + 1;
        let m = k;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === k) break;
        [heap[m], heap[k]] = [heap[k], heap[m]];
        k = m;
      }
    }
    return top;
  };
  const sid = (sj * nx + si) * 4 + startDir;
  g[sid] = 0;
  push(h(si, sj), sid);
  let goal = -1;
  while (heap.length) {
    const [, st] = pop();
    const dir = st & 3;
    const node = st >> 2;
    const i = node % nx;
    const j = (node - i) / nx;
    if (i === ei && j === ej) {
      goal = st;
      break;
    }
    for (let nd = 0; nd < 4; nd++) {
      if ((dir ^ 1) === nd && (dir >> 1) === (nd >> 1)) continue; // no U-turns
      const ni = i + DX[nd];
      const nj = j + DY[nd];
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny || !ok[nj * nx + ni]) continue;
      const a = { x: xs[i], y: ys[j] };
      const b = { x: xs[ni], y: ys[nj] };
      if (obs.some((r) => segCrosses(a, b, r, 0))) continue;
      let cost = g[st] + Math.abs(b.x - a.x) + Math.abs(b.y - a.y) + (nd !== dir ? BEND_COST : 0);
      if (ni === ei && nj === ej && nd !== endDir) cost += BEND_COST;
      const ns = (nj * nx + ni) * 4 + nd;
      if (cost < g[ns]) {
        g[ns] = cost;
        prev[ns] = st;
        push(cost + h(ni, nj), ns);
      }
    }
  }
  if (goal < 0) return null;
  const path: Pt[] = [];
  for (let st = goal; st >= 0; st = prev[st]) {
    const node = st >> 2;
    const i = node % nx;
    path.push({ x: xs[i], y: ys[(node - i) / nx] });
  }
  path.reverse();
  const pts = simplify([{ x: s.x, y: s.y }, ...path, { x: e.x, y: e.y }]);
  // Convert the polyline to bend coordinates (see the top of this file).
  const bends: number[] = [];
  for (let k = 1; k <= pts.length - 3; k++) {
    const horiz = Math.abs(pts[k - 1].y - pts[k].y) < Math.abs(pts[k - 1].x - pts[k].x);
    bends.push(horiz ? pts[k].x : pts[k].y);
  }
  return bendsValid(bends, s, e) ? bends : null;
}

const segLen = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);

export function pathLength(pts: Pt[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += segLen(pts[i - 1], pts[i]);
  return L;
}

/** Point at distance d along a polyline, with the segment index. */
export function pointAt(pts: Pt[], d: number): { p: Pt; seg: number } {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const len = segLen(a, b);
    if (acc + len >= d || i === pts.length - 1) {
      const t = len === 0 ? 0 : Math.min(1, Math.max(0, (d - acc) / len));
      return { p: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, seg: i - 1 };
    }
    acc += len;
  }
  return { p: pts[0], seg: 0 };
}

/** Project a point onto the polyline; returns distance along it. */
export function projectOnPath(pts: Pt[], q: Pt): number {
  let best = Infinity;
  let bestD = 0;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const len = segLen(a, b);
    let t = 0;
    if (len > 0) {
      t = ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / (len * len);
      t = Math.min(1, Math.max(0, t));
    }
    const px = a.x + (b.x - a.x) * t;
    const py = a.y + (b.y - a.y) * t;
    const dist = Math.hypot(px - q.x, py - q.y);
    if (dist < best) {
      best = dist;
      bestD = acc + len * t;
    }
    acc += len;
  }
  return bestD;
}

export const LANE_SPACING = 6;

/**
 * Resolve every connection on a page. Automatic Z-shaped routes whose middle segments would
 * overlap are spread into parallel lanes, ordered so that they don't cross each other.
 * Lines leaving the same port share a lane (fan-out trunk).
 */
const pageRouteCache = new WeakMap<Page, { project: Project; routes: Map<string, ResolvedRoute> }>();

export function resolvePageRoutes(project: Project, page: Page): Map<string, ResolvedRoute> {
  // Pages are immutable (immer), so a page + project pair always resolves the same way.
  const hit = pageRouteCache.get(page);
  if (hit && hit.project === project) return hit.routes;
  const routes = computePageRoutes(project, page);
  const size = textSizesFor(project, page).line;
  for (const r of routes.values()) r.labelSize = size;
  markShared(routes);
  pageRouteCache.set(page, { project, routes });
  return routes;
}

function computePageRoutes(project: Project, page: Page): Map<string, ResolvedRoute> {
  const out = new Map<string, ResolvedRoute>();
  const autoZ: ResolvedRoute[] = [];
  const obstacles = pageObstacles(project, page);
  const bundled = new Set<string>();
  for (const b of page.bundles ?? []) if (resolveBundle(project, page, b, out, obstacles)) b.connIds.forEach((id) => bundled.add(id));
  for (const c of page.connections) {
    if (bundled.has(c.id)) continue;
    const r = resolveRoute(project, page, c, obstacles);
    if (!r) continue;
    out.set(c.id, r);
    const usable = !(c.bends && bendsValid(c.bends, r.s, r.e));
    if (usable && r.bends.length === 1 && axisOf(r.s) === axisOf(r.e)) autoZ.push(r);
  }
  // Group by the middle coordinate.
  const groups = new Map<number, ResolvedRoute[]>();
  for (const r of autoZ) {
    // U-shaped routes (jumpers: both ends face the same way) are laned separately from Z routes.
    const k = Math.round(r.bends[0] * 2) / 2 + (r.s.dx === r.e.dx && r.s.dy === r.e.dy ? 0.25 : 0);
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  const setBends = (r: ResolvedRoute, v: number) => {
    const bends = [v];
    const raw = rawPoints(r.s, r.e, bends);
    const nr: ResolvedRoute = { ...r, bends, raw, pts: simplify(raw), curve: undefined, ortho: undefined };
    out.set(r.conn.id, r.conn.curved ? curveOf(nr) : nr);
  };
  for (const [key, rs] of groups) {
    if (rs.length < 2) continue;
    const mid = Math.round(rs[0].bends[0] * 2) / 2;
    const horiz = axisOf(rs[0].s) === 'h';
    if (key !== mid) {
      laneUTurns(rs, horiz, setBends);
      continue;
    }
    const along = (p: Pt) => (horiz ? p.y : p.x);
    // Units: lines sharing a start endpoint move together.
    const units = new Map<string, ResolvedRoute[]>();
    for (const r of rs) {
      const key = JSON.stringify(r.conn.from);
      const u = units.get(key);
      if (u) u.push(r);
      else units.set(key, [r]);
    }
    const list = [...units.values()].map((u) => {
      const s0 = along(u[0].s);
      const ends = u.map((r) => along(r.e));
      return { u, s0, lo: Math.min(s0, ...ends), hi: Math.max(s0, ...ends), down: ends.reduce((a, b) => a + b, 0) / ends.length >= s0 };
    });
    // Cluster by overlapping spans.
    list.sort((a, b) => a.lo - b.lo);
    const clusters: (typeof list)[] = [];
    let cur: typeof list = [];
    let curHi = -Infinity;
    for (const it of list) {
      if (cur.length && it.lo > curHi + 0.5) {
        clusters.push(cur);
        cur = [];
        curHi = -Infinity;
      }
      cur.push(it);
      curHi = Math.max(curHi, it.hi);
    }
    if (cur.length) clusters.push(cur);
    for (const cl of clusters) {
      if (cl.length < 2) continue;
      const downs = cl.filter((x) => x.down).sort((a, b) => a.s0 - b.s0);
      const ups = cl.filter((x) => !x.down).sort((a, b) => b.s0 - a.s0);
      const ordered = [...downs, ...ups];
      const n = ordered.length;
      // Direction of travel along the first segment decides which side is "further".
      const sgn = horiz ? rs[0].s.dx || 1 : rs[0].s.dy || 1;
      ordered.forEach((it, k) => {
        const v = mid + sgn * ((n - 1) / 2 - k) * LANE_SPACING;
        for (const r of it.u) setBends(r, v);
      });
    }
  }
  roomForFanOutLabels(project, page, out, obstacles);
  return out;
}

/**
 * Jumpers and other U-shaped routes that would share a lane: nest them, the shortest span nearest
 * the block (at the normal stub distance) and each enclosing one a lane further out, so none
 * ends up flat against the block.
 */
function laneUTurns(rs: ResolvedRoute[], horiz: boolean, setBends: (r: ResolvedRoute, v: number) => void) {
  const along = (p: Pt) => (horiz ? p.y : p.x);
  const across = (p: Pt) => (horiz ? p.x : p.y);
  const dir = horiz ? rs[0].s.dx : rs[0].s.dy;
  // The innermost lane sits a stub beyond the furthest anchor of the group.
  const base = dir > 0 ? Math.max(...rs.flatMap((r) => [across(r.s), across(r.e)])) + STUB : Math.min(...rs.flatMap((r) => [across(r.s), across(r.e)])) - STUB;
  const items = rs.map((r) => ({ r, lo: Math.min(along(r.s), along(r.e)), hi: Math.max(along(r.s), along(r.e)), k: 0 }));
  items.sort((a, b) => a.hi - a.lo - (b.hi - b.lo));
  const placed: typeof items = [];
  for (const it of items) {
    // One lane further out than anything already placed that it overlaps (or shares an end with).
    const over = placed.filter((p) => p.lo <= it.hi + 0.5 && p.hi >= it.lo - 0.5 && !(p.lo === it.lo && p.hi === it.hi && JSON.stringify(p.r.conn.from) === JSON.stringify(it.r.conn.from)));
    it.k = over.length ? Math.max(...over.map((p) => p.k)) + 1 : 0;
    placed.push(it);
  }
  for (const it of items) setBends(it.r, base + dir * it.k * LANE_SPACING);
}

// ---------------------------------------------------------------------------------------------
// Snakes (bundles)

export const LEG_MIN = 18;

/** Width of a line label's gap. */
export function labelGapWidth(label: string, size = LABEL_SIZE) {
  return measureText(label, 'narrow', size) + 4;
}

/**
 * Resolve a bundle: a trunk route (stored in `out` under the bundle id) plus each member line as
 * leg → bar → trunk → bar → leg. Returns false (members then draw as normal lines) if the
 * geometry doesn't allow a bundle, e.g. an end isn't a block port.
 */
function resolveBundle(project: Project, page: Page, b: Bundle, out: Map<string, ResolvedRoute>, obstacles: Rect[]): boolean {
  const members = b.connIds.map((id) => page.connections.find((c) => c.id === id)).filter((c): c is Connection => !!c);
  if (members.length < 2) return false;
  const objA = members[0].from.objId;
  const ends = [];
  for (const c of members) {
    const s = resolveEndpoint(project, page, c.from);
    const e = resolveEndpoint(project, page, c.to);
    if (!s || !e) return false;
    const aIsFrom = c.from.objId === objA;
    ends.push({ c, a: aIsFrom ? s : e, b: aIsFrom ? e : s, aIsFrom, pa: isPortEndpoint(aIsFrom ? c.from : c.to), pb: isPortEndpoint(aIsFrom ? c.to : c.from) });
  }
  // A block end gets legs + a bar; a shape end (e.g. owner-furnished equipment drawn as a
  // rectangle) takes the trunk directly at the first line's attachment point.
  const portA = ends.every((x) => x.pa);
  const portB = ends.every((x) => x.pb);
  const labelW = Math.max(0, ...members.map((c) => (c.label ? labelGapWidth(c.label, textSizesFor(project, page).line) : 0)));
  const leg = Math.max(LEG_MIN, labelW + 12);
  const side = (anchors: Anchor[], isPort: boolean) => {
    if (!isPort) return { anchor: { ...anchors[0] }, bar: null as [Pt, Pt] | null };
    const dx = anchors[0].dx;
    if (anchors.some((a) => axisOf(a) !== 'h' || a.dx !== dx)) return null;
    const xs = anchors.map((a) => a.x);
    const ys = anchors.map((a) => a.y);
    const x = dx > 0 ? Math.max(...xs) + leg : Math.min(...xs) - leg;
    const y0 = Math.min(...ys);
    const y1 = Math.max(...ys);
    return { anchor: { x, y: (y0 + y1) / 2, dx, dy: 0 } as Anchor, bar: [{ x, y: y0 }, { x, y: y1 }] as [Pt, Pt] };
  };
  const A = side(ends.map((x) => x.a), portA);
  const B = side(ends.map((x) => x.b), portB);
  if (!A || !B) return false;
  const sT = A.anchor;
  const eT = B.anchor;
  const bends = b.bends && bendsValid(b.bends, sT, eT) ? b.bends : autoRoute(sT, eT, obstacles);
  const raw = rawPoints(sT, eT, bends);
  const pseudo: Connection = { id: b.id, from: members[0].from, to: members[0].to, bends: b.bends, label: b.label, labelT: null, style: b.style, curved: b.curved };
  let trunk: ResolvedRoute = {
    conn: pseudo,
    s: sT,
    e: eT,
    bends,
    raw,
    pts: simplify(raw),
    trunk: { bundle: b, bars: [A.bar, B.bar].filter((x): x is [Pt, Pt] => !!x), members: members.map((c) => c.id) },
  };
  if (b.curved) trunk = curveOf(trunk);
  out.set(b.id, trunk);
  const pts = trunk.pts;
  for (const x of ends) {
    const pre: Pt[] = portA ? [x.a, { x: sT.x, y: x.a.y }, sT] : [sT];
    const post: Pt[] = portB ? [eT, { x: eT.x, y: x.b.y }, x.b] : [eT];
    let full = simplify([...pre, ...pts.slice(1, -1), ...post]);
    if (!x.aIsFrom) full = full.reverse();
    const legA: [Pt, Pt] | null = portA ? [{ x: x.a.x, y: x.a.y }, { x: sT.x, y: x.a.y }] : null;
    const legB: [Pt, Pt] | null = portB ? [{ x: x.b.x, y: x.b.y }, { x: eT.x, y: x.b.y }] : null;
    const legs = (x.aIsFrom ? [legA, legB] : [legB, legA]).filter((l): l is [Pt, Pt] => !!l);
    out.set(x.c.id, { conn: x.c, s: x.aIsFrom ? x.a : x.b, e: x.aIsFrom ? x.b : x.a, bends: [], raw: full, pts: full, legs });
  }
  return true;
}

/** Fan-out: how much of each line runs along another line from the same port (labels avoid it). */
function markShared(routes: Map<string, ResolvedRoute>) {
  const rs = [...routes.values()].filter((r) => !r.trunk && !r.legs && !r.curve && r.pts.length >= 2);
  const groups = new Map<string, { r: ResolvedRoute; pts: Pt[]; atStart: boolean }[]>();
  for (const r of rs)
    for (const [e, atStart] of [
      [r.conn.from, true],
      [r.conn.to, false],
    ] as const) {
      if (!isPortEndpoint(e)) continue;
      const k = e.objId + '/' + e.portId;
      const pts = atStart ? r.pts : [...r.pts].reverse();
      (groups.get(k) ?? groups.set(k, []).get(k)!).push({ r, pts, atStart });
    }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    for (const a of g) {
      let best = 0;
      for (const b of g) if (b !== a) best = Math.max(best, commonPrefix(a.pts, b.pts));
      if (a.atStart) a.r.sharedStart = Math.max(a.r.sharedStart ?? 0, best);
      else a.r.sharedEnd = Math.max(a.r.sharedEnd ?? 0, best);
    }
  }
}

/** Length two polylines starting at the same point run together. */
function commonPrefix(a: Pt[], b: Pt[]): number {
  const eq = (p: Pt, q: Pt) => Math.abs(p.x - q.x) < 0.01 && Math.abs(p.y - q.y) < 0.01;
  if (!eq(a[0], b[0])) return 0;
  let L = 0;
  for (let i = 1; i < a.length && i < b.length; i++) {
    const da = { x: Math.sign(Math.round((a[i].x - a[i - 1].x) * 100)), y: Math.sign(Math.round((a[i].y - a[i - 1].y) * 100)) };
    const db = { x: Math.sign(Math.round((b[i].x - b[i - 1].x) * 100)), y: Math.sign(Math.round((b[i].y - b[i - 1].y) * 100)) };
    if (da.x !== db.x || da.y !== db.y) break;
    const la = Math.hypot(a[i].x - a[i - 1].x, a[i].y - a[i - 1].y);
    const lb = Math.hypot(b[i].x - b[i - 1].x, b[i].y - b[i - 1].y);
    L += Math.min(la, lb);
    if (!eq(a[i], b[i])) break;
  }
  return L;
}

/**
 * Fan-out (several automatic lines from one port, each with one bend): when a branch is too short
 * for its label, the shared bend moves back toward the port, so the lines fork near it and every
 * label sits on its own branch. Kept where it is if the moved route would cross something.
 */
function roomForFanOutLabels(project: Project, page: Page, out: Map<string, ResolvedRoute>, obstacles: Rect[]) {
  const size = textSizesFor(project, page).line;
  const units = new Map<string, ResolvedRoute[]>();
  for (const r of out.values()) {
    if (r.trunk || r.legs || r.curve || r.conn.bends || r.bends.length !== 1 || !isPortEndpoint(r.conn.from) || axisOf(r.s) !== 'h' || axisOf(r.e) !== 'h') continue;
    const k = JSON.stringify(r.conn.from);
    (units.get(k) ?? units.set(k, []).get(k)!).push(r);
  }
  for (const rs of units.values()) {
    if (rs.length < 2 || !rs.some((r) => r.conn.label)) continue;
    const dir = rs[0].s.dx;
    const v0 = rs[0].bends[0];
    if (rs.some((r) => Math.abs(r.bends[0] - v0) > 0.01 || r.s.dx !== dir || (r.e.x - r.s.x) * dir <= 0)) continue;
    let v = v0;
    for (const r of rs) if (r.conn.label) {
      const need = labelGapWidth(r.conn.label, size) + 16;
      v = dir > 0 ? Math.min(v, r.e.x - need) : Math.max(v, r.e.x + need);
    }
    const sx = rs[0].s.x + dir * 6;
    v = dir > 0 ? Math.max(v, sx) : Math.min(v, sx);
    if (Math.abs(v - v0) < 0.01) continue;
    const moved = rs.map((r) => {
      const raw = rawPoints(r.s, r.e, [v]);
      return { ...r, bends: [v], raw, pts: simplify(raw) } as ResolvedRoute;
    });
    const encloses = (o: Rect, p: Pt) => p.x > o.x && p.x < o.x + o.w && p.y > o.y && p.y < o.y + o.h;
    const blocked = moved.some((r) => {
      const obs = obstacles.filter((o) => !encloses(o, r.s) && !encloses(o, r.e));
      return r.pts.some((p, i) => i > 0 && obs.some((o) => segCrosses(r.pts[i - 1], p, o)));
    });
    if (!blocked) for (const r of moved) out.set(r.conn.id, r);
  }
}
