// Document model. All geometry is in PDF points (1/72 in), page origin top-left, y down.

export type Id = string;

export type Direction = 'IN' | 'OUT' | 'BIDIR';
export type Side = 'L' | 'R';

export interface PortDef {
  id: Id;
  name: string;
  signal: string;
  connector: string;
  dir: Direction;
}

/** A block definition. `left` holds the IN column, `right` the OUT column (a port's direction is its column). */
export interface BlockDef {
  id: Id;
  manufacturer: string;
  model: string;
  /** (Older files) default friendly name — no longer used: new devices start without a name. */
  defaultName?: string;
  left: PortDef[];
  right: PortDef[];
  /** For project-local copies: the library definition this was copied from. */
  libraryId?: Id;
  /** Physical size for rack elevations (none = not set; placed as 1RU full width). */
  rack?: RackSpec;
  /**
   * Patch panel: not an electronic device, so no IN / OUT columns — one numbered row per port that
   * takes a line on either side. Stored as matching pairs `left[i]` / `right[i]` (same name, signal
   * and connector), so ports, lines, tags and the cable list work as for any block. The grid
   * (rows × columns on the panel's face) gives the port count.
   */
  panel?: { rows: number; cols: number };
  /** Derived, never saved: on the copy a block draws with rows hidden — the device's port count and how many are hidden. */
  shown?: { total: number; hidden: number };
}

/** Rack size of a model. Rack-mount gear: height from the RU count (1RU = 1.75"). */
export interface RackSpec {
  /** Rack units tall (rack-mount gear). */
  ru: number;
  /**
   * Fraction of the 19" rack width: full, half (2 per space) or a third (3 per space); `custom` =
   * not rack-mount (sits on a shelf), drawn at its real width × height (`w`, `h`).
   */
  width?: 'full' | 'half' | 'third' | 'custom';
  /** Depth behind the front rail, inches (used by the side view). */
  depth?: number;
  /** Not rack-mount: real width and height, inches. */
  w?: number;
  h?: number;
  /** A picture of the front panel, kept with the model (library and project): units without their own picture show it. */
  face?: Asset;
}

export type RackAccessory = 'blank' | 'brush' | 'vent' | 'shelf' | 'drawer';

/** Where a rack unit's manufacturer / model / name go: on its face, beside the rack (left / right), or nowhere. */
export type RackLabelSide = 'face' | 'left' | 'right' | 'none';

export type DashStyle = 'solid' | 'dashed' | 'dotted';

export interface StrokeStyle {
  color: string;
  width: number;
  dash: DashStyle;
}

export interface ProjectDevice {
  id: Id;
  /** Project-local block definition id (key into Project.blockDefs). */
  defId: Id;
  name: string;
}

interface ObjBase {
  id: Id;
  x: number;
  y: number;
}

export interface BlockObj extends ObjBase {
  kind: 'block';
  deviceId: Id;
  scale: number;
  border: StrokeStyle;
  /** This block's own port list (edited for this block only); otherwise the device's definition. */
  defId?: Id;
  /** Rows hidden on this block (e.g. the audio ports on a network page). */
  hidden?: Id[];
  /** Background colour; undefined = white, null = no fill (transparent). */
  fill?: string | null;
}

export type TextAlign = 'left' | 'center' | 'right';
export type VAlign = 'top' | 'middle' | 'bottom';

/** Text content shared by text boxes and rectangles (a rectangle can hold text too). */
export interface TextProps {
  text: string;
  fontSize: number;
  bold: boolean;
  align: TextAlign;
  valign: VAlign;
  color: string;
  /** Word-wrap long lines (otherwise only explicit line breaks). Text always shrinks to fit its box. */
  wrap?: boolean;
  /** Text direction: none = horizontal; 'up' = rotated to read bottom-to-top; 'down' = top-to-bottom. */
  textDir?: 'up' | 'down';
}

/** Objects with a box that can be rotated about their centre (everything except blocks and tags). */
interface BoxBase extends ObjBase {
  w: number;
  h: number;
  /** Rotation in degrees, clockwise, about the box centre. */
  rot?: number;
  /**
   * Spread the lines that attach to the same side (at its centre) evenly along that side —
   * two at 1/3 and 2/3, three at quarters, … — instead of all on the centre point.
   */
  stagger?: boolean;
}

export interface TextObj extends BoxBase, TextProps {
  kind: 'text';
  border: StrokeStyle | null;
  fill: string | null;
}

export interface RectObj extends BoxBase, TextProps {
  kind: 'rect';
  border: StrokeStyle;
  fill: string | null;
}

export interface EllipseObj extends BoxBase, TextProps {
  kind: 'ellipse';
  border: StrokeStyle;
  fill: string | null;
}

/** Labelled grouping frame: moving it moves what's inside. Label in a band along the top (`text`). */
export interface ContainerObj extends BoxBase, TextProps {
  kind: 'container';
  border: StrokeStyle;
  fill: string | null;
  /** Fill of the label band (null = none). */
  headerFill: string | null;
}

/**
 * Text box with a pointer. The pointer's tip is `tail` (offset from the box's x/y, page-oriented,
 * so rotating the callout doesn't move it), or glued to a point of another object (`tailTo`).
 */
export interface CalloutObj extends BoxBase, TextProps {
  kind: 'callout';
  border: StrokeStyle;
  fill: string | null;
  tail: { x: number; y: number };
  /** Glued to a point of an object (fractions of its box) or of a line (fraction of its length). */
  tailTo?: { objId: Id; fx: number; fy: number } | { connId: Id; t: number };
  /** Outline: a box with a wedge (default) or a thought-bubble cloud with trailing bubbles. */
  shape?: 'box' | 'cloud';
}

export type ArrowEnds = 'none' | 'start' | 'end' | 'both';

/**
 * A drawn line / arrow (not a connection): runs along the middle of its box, from (x, y+h/2) to
 * (x+w, y+h/2), turned by `rot` — so length = w and direction = rot.
 */
export interface LineObj extends BoxBase {
  kind: 'line';
  border: StrokeStyle;
  arrows: ArrowEnds;
  /** Start / end glued to an object (fractions of its box; a drawn line uses fy = 0.5) or a connector (fraction of its length). */
  ends?: [LineGlue | null, LineGlue | null];
}

export type LineGlue = { objId: Id; fx: number; fy: number } | { connId: Id; t: number };

/** Imported image (PNG/JPG), single PDF page (stays vector) or SVG (converted to vector paths). */
export interface ImageObj extends BoxBase {
  kind: 'image';
  assetId: Id;
  border: StrokeStyle | null;
}

export type TagDir = 'auto' | 'TO' | 'FROM';

/**
 * Reference tag: a box at the end of a line pointing to a device (optionally one of its ports)
 * anywhere in the project. Its text is generated: `TO|FROM (page#) NAME [PORT] [note]`. Size is automatic.
 */
export interface TagObj extends ObjBase {
  kind: 'tag';
  target: { deviceId: Id; portId?: Id } | null;
  dir: TagDir;
  showPort: boolean;
  note: string;
  fontSize: number;
  border: StrokeStyle;
  fill: string | null;
  /** Fixed height (e.g. the row height of the port it sits at, so stacked tags line up); none = from the font. */
  height?: number;
  /** The matching tag at the far end (on the other page), kept in step automatically. */
  pairId?: Id;
  /** Created automatically as the far end of another tag. */
  auto?: boolean;
  /**
   * Open end: the line's far end isn't known yet. Drawn as a bold severed mark (//) in the border
   * colour instead of a box with text; no target. Dragging it onto a port connects the line there;
   * "Make reference tag" turns it into a normal tag.
   */
  open?: boolean;
}

/**
 * Rack elevation: a numbered rack outline (front view, optionally a side view on its left) with a
 * title above. x/y is the top-left of the whole drawing; its size follows from the settings.
 */
export interface RackObj extends ObjBase {
  kind: 'rack';
  /** Rack units of mounting space. */
  ru: number;
  /** Title (e.g. "Backstage 40U Rack") and tag (e.g. AV1, shown in quotes) above the rack. */
  name: string;
  tag: string;
  /** Cabinet: grey side panels; frame: black open frame / wall rack. */
  frame: 'cabinet' | 'frame';
  casters?: boolean;
  /** Rack-unit numbers on the left rail. */
  numbers: boolean;
  /** Also draw the side view (depth) on the left. */
  side?: boolean;
  /** Depth between the front and rear rails, inches (side view). */
  depth: number;
  /** Drawing scale: points per inch. */
  scale: number;
  /** Derived (kept up to date by syncRacks): how far the deepest unit sticks out past the rear rail, inches. */
  over?: number;
  /** Default place for the units' labels (default: on their faces). */
  labels?: Exclude<RackLabelSide, 'none'>;
  /** Derived (syncRacks): width of the label columns beside the rack, inches. */
  labW?: [number, number];
  /** Derived (syncRacks): offset of the front view from x, inches — kept so the front view doesn't move when the left side grows. */
  fx?: number;
}

/**
 * A device mounted in a rack (the same project device as its schematic blocks). In a rack, x/y
 * are kept in step with the rack (see syncRacks); a unit outside any rack is drawn on its own.
 */
export interface RackUnitObj extends ObjBase {
  kind: 'rackunit';
  /** The device ('' for accessories and image faces). */
  deviceId: Id;
  /** Rack hardware instead of a device: blank / brush / vent panel or a shelf. */
  accessory?: RackAccessory;
  /** An imported image / PDF / SVG drawn as the unit's face (an image-only unit, or a device's face picture). */
  assetId?: Id;
  /** Face picture: stretched to fill the space (default) or kept in proportion, and how big (% of the space, centred). */
  faceFit?: 'fit';
  faceScale?: number;
  /** Where its label goes (default: the rack's setting; side for a device with a face picture). */
  labelSide?: RackLabelSide;
  /** Own size (accessories and image faces); devices take theirs from their model. */
  size?: { ru: number; width?: 'full' | 'half' | 'third'; depth?: number };
  /** Optional text on an accessory / image unit (e.g. "BLANK PANEL"). */
  label?: string;
  rackId: Id | null;
  /** Lowest rack unit it occupies (1 = bottom space). */
  u: number;
  /** Position across the rack for half / third-width units (0-based from the left). */
  slot: number;
  /** Not-rack-mount devices in a rack (on a shelf): top-left offset from the mounting area's top-left, inches. */
  at?: { x: number; y: number };
  /** Face colour (null = default) and text colour. */
  fill: string | null;
  color: string;
  /** Points per inch when outside a rack (in a rack the rack's scale applies). */
  scale: number;
}

export type PageObject = BlockObj | TextObj | RectObj | EllipseObj | ContainerObj | CalloutObj | ImageObj | TagObj | LineObj | RackObj | RackUnitObj;
/** Objects that have a free box (x, y, w, h, rot). */
export type BoxObj = Exclude<PageObject, BlockObj | TagObj | RackObj | RackUnitObj>;
/** Objects that hold editable text in their box. */
export type TextualObj = TextObj | RectObj | EllipseObj | ContainerObj | CalloutObj;

/** Where a connection ends. For blocks a port; for shapes a point on the outline (fractions of w/h). */
export type Endpoint =
  | { objId: Id; portId: Id }
  | { objId: Id; fx: number; fy: number };

export interface Connection {
  id: Id;
  from: Endpoint;
  to: Endpoint;
  /**
   * Orthogonal route as alternating bend coordinates (see routing.ts). null = automatic.
   */
  bends: number[] | null;
  label: string;
  /** Label position along the line, 0..1 of total length. null = automatic (middle of the longest horizontal run). */
  labelT: number | null;
  style: StrokeStyle;
  /** Curved: the right-angle route smoothed. */
  curved?: boolean;
  /** Show the label near both ends instead of once along the line. */
  labelEnds?: boolean;
  /** With labelEnds: positions of the start / end label (0..1 of length); null = automatic, near that end. */
  labelEndsT?: [number | null, number | null];
  /** Cable list: list this cable To → From (the drawing is unchanged). */
  listReversed?: boolean;
}

/**
 * Snake: ≥4 lines of one signal type between the same two blocks drawn as one heavier trunk.
 * Each line keeps a short leg (with its full label) at each end; legs join a bar, bars join the trunk.
 */
export interface Bundle {
  id: Id;
  connIds: Id[];
  label: string;
  /** Trunk route (same encoding as Connection.bends). null = automatic. */
  bends: number[] | null;
  style: StrokeStyle;
  /** Curved trunk. */
  curved?: boolean;
}

/** Printed sheet sizes (landscape), plus a custom sheet and an endless page for the screen. */
export type PresetSizeId = 'letter' | 'legal' | 'tabloid' | 'a4' | 'a3' | 'ansiC' | 'ansiD' | 'archD';
export type PageSizeId = PresetSizeId | 'custom' | 'infinite';

export interface Page {
  id: Id;
  name: string;
  size: PageSizeId;
  /** Sheet size in points (72 per inch) when `size` is 'custom'. */
  customSize?: { w: number; h: number };
  objects: PageObject[];
  connections: Connection[];
  bundles: Bundle[];
  /** Overrides of the project's default text sizes for this page. */
  textSizes?: Partial<TextSizes>;
}

/** Default text sizes (pt): line labels, block port text, new text boxes / shapes. */
export interface TextSizes {
  line: number;
  block: number;
  text: number;
}

export interface ProjectInfo {
  name: string;
  address: string;
  designerName: string;
  copyright: string;
  phone: string;
  email: string;
  /** Asset id of the logo, if any. */
  logoAssetId: string | null;
  created: string; // ISO date
  modified: string; // ISO date, updated on save
  revision: string;
}

export interface Asset {
  mime: string;
  /** base64 data (no data: prefix) */
  data: string;
  /** Natural size (pixels for images, points for PDF/SVG), used to keep the aspect ratio. */
  w: number;
  h: number;
  /** PDF: page index used (0-based). */
  page?: number;
  /** PDF: raster preview for the screen (the export embeds the original page as vector). */
  preview?: { mime: string; data: string };
  /** SVG: the drawing converted to vector paths in a w×h box (drawn on screen and in the PDF). */
  vector?: VectorPath[];
}

export interface VectorPath {
  /** SVG path data, absolute M/L/C/Z only. */
  d: string;
  fill: string | null;
  stroke: string | null;
  width: number;
  evenOdd?: boolean;
}

export interface Project {
  version: 1;
  info: ProjectInfo;
  pages: Page[];
  devices: Record<Id, ProjectDevice>;
  blockDefs: Record<Id, BlockDef>;
  assets: Record<Id, Asset>;
  /** Line colour / style per signal type (used when `signalColors` is on). Keys are upper-case signal names. */
  signalStyles?: Record<string, SignalStyle>;
  signalColors?: boolean;
  /** Automatic numbering of new line labels. */
  autoLabel?: AutoLabel;
  /** Signal types for this project (block editor suggestions, signal colours); new projects copy the app list. */
  signalTypes?: string[];
  /** Uploaded fonts replacing the built-in ones (embedded in the project and in PDFs). */
  fonts?: { narrow?: CustomFont; title?: CustomFont };
  /** Default text sizes; missing = projects from before the setting (6.5 pt lines and blocks). */
  textSizes?: TextSizes;
  /** Project notes / punch list, in list order (done ones are kept at the bottom). */
  notes?: Note[];
}

/** What a note is about: a page, or something on it (object or line), or one port of a block. */
export interface NoteRef {
  pageId: Id;
  /** Object or line id; none = the page itself. */
  id?: Id;
  /** With a block's id: one of its ports. */
  portId?: Id;
}

export interface Note {
  id: Id;
  text: string;
  done?: boolean;
  refs: NoteRef[];
  /** ISO time it was written. */
  created: string;
}

/** An uploaded font family: asset ids of its regular and (optional) bold TTF/OTF files. */
export interface CustomFont {
  name: string;
  regular: Id;
  bold?: Id;
}

export interface SignalStyle {
  color: string;
  dash?: DashStyle;
}

export interface AutoLabel {
  on: boolean;
  prefix: string;
  /** Next number to hand out. */
  next: number;
  /** Zero-padded to this many digits (e.g. 3 → 007). */
  digits: number;
}

export function isPortEndpoint(e: Endpoint): e is { objId: Id; portId: Id } {
  return (e as { portId?: Id }).portId !== undefined;
}
