// File → Open demo project: a small but complete example (a church AV system) built with the app's
// own actions, so it always matches the current model. Two pages, video / audio / network gear, a
// patch panel, a rack elevation, paired reference tags, a snake, an open end and every kind of shape.
import type { BlockDef, Endpoint, Id, PortDef, RackUnitObj } from '../model/types';
import { newId } from '../model/ids';
import { makePanelPorts, newPage, newProject } from '../model/project';
import { getState, replaceProject, setState, updateProject } from './store';
import {
  addCallout,
  addContainer,
  addEllipse,
  addLine,
  addOpenEnds,
  addRect,
  addTag,
  addText,
  bundleSelection,
  connect,
  patchBundles,
  patchConnections,
  patchObjects,
  placeBlock,
  renameDevice,
  setTagTarget,
} from './actions';
import { addRack } from './rackActions';
import { portAnchor, blockSize } from '../model/blockGeometry';
import { tagRowFit, tagSize } from '../model/tags';

type Row = [string, string, string];

const ports = (dir: 'IN' | 'OUT', rows: Row[]): PortDef[] => rows.map(([name, signal, connector]) => ({ id: newId('pt'), name, signal, connector, dir }));
const seq = (prefix: string, n: number, signal: string, connector: string, from = 1): Row[] => Array.from({ length: n }, (_, i) => [`${prefix} ${i + from}`, signal, connector]);

function def(manufacturer: string, model: string, left: Row[], right: Row[], rack?: BlockDef['rack']): BlockDef {
  return { id: newId('bd'), manufacturer, model, left: ports('IN', left), right: ports('OUT', right), rack };
}

const DEFS = () => ({
  camera: def('Generic', 'PTZ Camera', [['LAN (PoE)', 'DATA', 'RJ45']], [
    ['SDI OUT', 'SDI', 'BNC'],
    ['HDMI OUT', 'HDMI', 'HDMI'],
  ]),
  switcher: def(
    'Generic',
    'Video Switcher 4x2',
    [...seq('SDI IN', 4, 'SDI', 'BNC'), ['LAN', 'DATA', 'RJ45']],
    [
      ['PGM OUT', 'SDI', 'BNC'],
      ['AUX OUT', 'SDI', 'BNC'],
      ['MV OUT', 'HDMI', 'HDMI'],
    ],
    { ru: 1, depth: 12 },
  ),
  display: def('Generic', 'Display 65"', [
    ['HDMI 1', 'HDMI', 'HDMI'],
    ['HDMI 2', 'HDMI', 'HDMI'],
  ], []),
  encoder: def('Generic', 'Stream Encoder', [
    ['SDI IN', 'SDI', 'BNC'],
    ['AUDIO IN L', 'AUDIO', 'XLR'],
    ['AUDIO IN R', 'AUDIO', 'XLR'],
  ], [['LAN', 'DATA', 'RJ45']], { ru: 1, width: 'half', depth: 8 }),
  netSwitch: def('Generic', 'Network Switch 8-Port', seq('PORT', 4, 'DATA', 'RJ45'), seq('PORT', 4, 'DATA', 'RJ45', 5), { ru: 1, depth: 9 }),
  mixer: def(
    'Generic',
    'Digital Mixer 16',
    seq('MIC', 8, 'AUDIO', 'XLR'),
    [
      ['MAIN L', 'AUDIO', 'XLR'],
      ['MAIN R', 'AUDIO', 'XLR'],
      ['AUX 1', 'AUDIO', 'XLR'],
      ['AUX 2', 'AUDIO', 'XLR'],
      ['DANTE PRI', 'DANTE', 'RJ45'],
    ],
    { ru: 3, depth: 14 },
  ),
  stageBox: def('Generic', 'Stage Box 8x0', [], seq('CH', 8, 'AUDIO', 'XLR'), { ru: 2, depth: 6 }),
  speaker: def('Generic', 'Powered Speaker', [['LINE IN', 'AUDIO', 'XLR']], []),
  panel: makePanelPorts(def('Generic', 'Cat6 Patch Panel 8', [], [], { ru: 1, depth: 3 }), 1, 8, 'DATA', 'RJ45'),
});

/** Port id of a block by name (searching both columns; patch panels: `side` picks the column). */
function port(blockId: Id, name: string, side?: 'L' | 'R'): Endpoint {
  const s = getState();
  const pg = s.project.pages.find((p) => p.objects.some((o) => o.id === blockId))!;
  const o = pg.objects.find((x) => x.id === blockId)!;
  if (o.kind !== 'block') throw new Error('not a block');
  const d = s.project.blockDefs[s.project.devices[o.deviceId].defId];
  const cols = side === 'L' ? [d.left] : side === 'R' ? [d.right] : [d.left, d.right];
  const p = cols.flat().find((x) => x.name === name);
  if (!p) throw new Error(`No port ${name} on ${d.model}`);
  return { objId: blockId, portId: p.id };
}

function block(d: BlockDef, x: number, y: number, name: string): Id {
  // placeBlock with fromLibrary=false uses the project's own copy of the definition.
  if (!getState().project.blockDefs[d.id]) updateProject((dr) => void (dr.blockDefs[d.id] = d), false);
  const id = placeBlock(d, x, y, false);
  const o = getState().project.pages.flatMap((p) => p.objects).find((x) => x.id === id);
  if (o?.kind === 'block') renameDevice(o.deviceId, name);
  return id;
}

/** An open end at a port (the far end isn't known yet), with its line labelled. */
function openEnd(at: Endpoint, label: string) {
  if (!('portId' in at)) return;
  addOpenEnds([{ objId: at.objId, portId: at.portId }]);
  const sel = getState().selection;
  patchConnections(sel, (c) => void (c.label = label), false);
}

function line(a: Endpoint, b: Endpoint, label: string): Id {
  const id = connect(a, b, { quiet: true })!;
  patchConnections([id], (c) => void (c.label = label));
  return id;
}

/** A line from a port to a reference tag placed `dx` out from it, pointing at `target`. */
function tagLine(from: Endpoint, dx: number, label: string, target: { deviceId: Id; portId?: Id }) {
  const s = getState();
  const pg = s.project.pages.find((p) => p.id === s.pageId)!;
  const o = pg.objects.find((x) => x.id === from.objId);
  if (o?.kind !== 'block' || !('portId' in from)) return;
  const a = portAnchor(s.project, o, from.portId)!;
  const left = dx < 0;
  const id = addTag(a.x + dx, a.y);
  patchObjects([id], (t) => void Object.assign(t, tagRowFit(o.scale)), false);
  const cid = connect(from, { objId: id, fx: left ? 1 : 0, fy: 0.5 }, { quiet: true });
  if (cid) patchConnections([cid], (c) => void (c.label = label), false);
  setTagTarget(id, target);
  // Centre it on the port's row; a tag left of its port keeps its right edge at the line's end.
  const t = getState().project.pages.flatMap((p) => p.objects).find((x) => x.id === id);
  if (t?.kind === 'tag') {
    const sz = tagSize(getState().project, t);
    patchObjects([id], (tt) => void ((tt.y = a.y - sz.h / 2), left && (tt.x = a.x + dx - sz.w)), false);
  }
}

const deviceOf = (blockId: Id) => {
  const o = getState().project.pages.flatMap((p) => p.objects).find((x) => x.id === blockId);
  return o?.kind === 'block' ? o.deviceId : '';
};

export function buildDemoProject() {
  const prefs = getState().prefs;
  const p = newProject({ ...prefs, logo: null, defaultPageSize: 'tabloid' });
  const today = new Date().toISOString();
  p.info = {
    ...p.info,
    name: 'Demo — Grace Chapel AV',
    address: '123 Example Street\nSpringfield, ST 00000',
    designerName: 'Schema demo',
    copyright: 'Example Integration Co.',
    phone: '(555) 010-0199',
    email: 'design@example.com',
    created: today,
    modified: today,
    revision: 'A',
  };
  p.autoLabel = { on: false, prefix: 'C-', next: 40, digits: 3 };
  p.pages[0].name = 'Video & network';
  p.pages.push(newPage('Audio & rack', 'tabloid'));
  replaceProject(p, null, '');
  const D = DEFS();
  const [pg1, pg2] = getState().project.pages.map((x) => x.id);

  // ---------------------------------------------------------------- Page 1: video and network
  setState({ pageId: pg1 });
  const cam1 = block(D.camera, 54, 90, 'CAM-1');
  const cam2 = block(D.camera, 54, 198, 'CAM-2');
  const sw = block(D.switcher, 324, 99, 'VSW-1');
  const disp = block(D.display, 666, 90, 'LOBBY TV');
  const enc = block(D.encoder, 702, 225, 'ENC-1');
  const net = block(D.netSwitch, 324, 414, 'NET-SW-1');
  const pp = block(D.panel, 612, 405, 'PP-1');

  line(port(cam1, 'SDI OUT'), port(sw, 'SDI IN 1'), 'V-101');
  line(port(cam2, 'SDI OUT'), port(sw, 'SDI IN 2'), 'V-102');
  line(port(sw, 'MV OUT'), port(disp, 'HDMI 1'), 'V-110');
  line(port(sw, 'PGM OUT'), port(enc, 'SDI IN'), 'V-120');
  // Network: switch → patch panel (rack side) → cameras out in the room (field side).
  line(port(net, 'PORT 5'), port(pp, '1', 'L'), 'N-201');
  line(port(net, 'PORT 6'), port(pp, '2', 'L'), 'N-202');
  line(port(net, 'PORT 7'), port(pp, '3', 'L'), 'N-203');
  line(port(net, 'PORT 4'), port(pp, '4', 'L'), 'N-204');
  // The patch panel's field side out to the cameras' PoE ports: tags instead of long lines.
  tagLine(port(pp, '1', 'R'), 36, 'N-101', { deviceId: deviceOf(cam1) });
  tagLine(port(pp, '2', 'R'), 36, 'N-102', { deviceId: deviceOf(cam2) });
  tagLine(port(pp, '3', 'R'), 36, 'N-103', { deviceId: deviceOf(sw) });
  line(port(enc, 'LAN'), port(net, 'PORT 2'), 'N-211');
  // A cable that's found on site but not traced yet: an open end, labelled.
  openEnd(port(net, 'PORT 8'), 'N-299');

  // Shapes: a container for the booth, a text note, a callout, an arrow, a bubble.
  const booth = addContainer(300, 54, 252, 180);
  patchObjects([booth], (o) => void ('text' in o && (o.text = 'TECH BOOTH')), false);
  const title = addText(54, 612, 'Cameras are fed PoE from NET-SW-1 through PP-1.\nDouble-click a reference tag to jump to the other page.', 340, 40);
  patchObjects([title], (o) => void ('text' in o && ((o.align = 'left'), (o.fontSize = 9))), false);
  const call = addCallout(882, 36, 'box', 130, 34);
  patchObjects([call], (o) => void (o.kind === 'callout' && ((o.text = 'Wall-mounted in the lobby'), (o.tail = { x: -30, y: 80 }))), false);
  const bub = addCallout(72, 330, 'cloud', 150, 64);
  patchObjects([bub], (o) => void (o.kind === 'callout' && ((o.text = 'Future: CAM-3 on SDI IN 3?'), (o.tail = { x: 150, y: -40 }))), false);
  addLine(400, 636, 600, 560, 'end');

  // ---------------------------------------------------------------- Page 2: audio and the rack
  setState({ pageId: pg2 });
  const stage = block(D.stageBox, 54, 90, 'STAGE-1');
  const mix = block(D.mixer, 342, 90, 'MIX-1');
  const spkL = block(D.speaker, 702, 72, 'SPK-L');
  const spkR = block(D.speaker, 702, 252, 'SPK-R');
  const snake: Id[] = [];
  for (let i = 1; i <= 8; i++) snake.push(line(port(stage, `CH ${i}`), port(mix, `MIC ${i}`), `A-${300 + i}`));
  setState({ selection: snake });
  bundleSelection();
  const bundleId = getState().selection[0];
  if (bundleId) patchBundles([bundleId], (b) => void (b.label = 'SNK-1'));
  line(port(mix, 'MAIN L'), port(spkL, 'LINE IN'), 'A-320');
  line(port(mix, 'MAIN R'), port(spkR, 'LINE IN'), 'A-321');
  // The mixer's audio to the stream encoder on page 1: paired reference tags.
  tagLine(port(mix, 'AUX 1'), 36, 'A-330', { deviceId: deviceOf(enc), portId: (port(enc, 'AUDIO IN L') as { portId: Id }).portId });
  tagLine(port(mix, 'AUX 2'), 36, 'A-331', { deviceId: deviceOf(enc), portId: (port(enc, 'AUDIO IN R') as { portId: Id }).portId });
  // Dante to the network switch on page 1 (the switch is also in the rack on this page).
  tagLine(port(mix, 'DANTE PRI'), 36, 'N-220', { deviceId: deviceOf(net), portId: (port(net, 'PORT 3') as { portId: Id }).portId });

  // Shapes on this page: a rectangle for owner-furnished gear, an ellipse, a text box.
  const ofe = addRect(702, 360, 126, 54);
  patchObjects([ofe], (o) => void ('text' in o && (o.text = 'OWNER-FURNISHED\nASSISTED LISTENING')), false);
  const ofeLine = connect(port(mix, 'MAIN R'), { objId: ofe, fx: 0, fy: 0.5 }, { quiet: true });
  if (ofeLine) patchConnections([ofeLine], (c) => void (c.label = 'A-322'), false);
  const ell = addEllipse(70, 450, 130, 60);
  patchObjects([ell], (o) => void ('text' in o && (o.text = 'Stage left\nfloor pocket')), false);
  const note = addText(54, 612, 'Rack AV1 shows the same devices as the schematics — rename one and both follow.', 330, 30);
  patchObjects([note], (o) => void ('text' in o && (o.align = 'left')), false);

  // Rack elevation with the devices from both pages, plus a blank and a vent panel.
  const rackId = addRack(780, 440, 12);
  const unit = (deviceId: Id, u: number, slot = 0): RackUnitObj => ({ id: newId('ob'), kind: 'rackunit', deviceId, rackId, u, slot, x: 0, y: 0, fill: null, color: '#000000', scale: 8 });
  const acc = (accessory: 'blank' | 'vent', u: number, ru = 1): RackUnitObj => ({ ...unit('', u), accessory, size: { ru } });
  updateProject((d) => {
    const pg = d.pages.find((x) => x.id === pg2)!;
    const r = pg.objects.find((o) => o.id === rackId);
    if (r?.kind === 'rack') {
      r.name = 'Booth 12U Rack';
      r.scale = 9;
    }
    pg.objects.push(
      unit(deviceOf(pp), 12),
      unit(deviceOf(net), 11),
      acc('blank', 10),
      unit(deviceOf(sw), 9),
      unit(deviceOf(enc), 8, 0),
      acc('vent', 7),
      unit(deviceOf(mix), 4),
      acc('blank', 3),
      unit(deviceOf(stage), 1),
    );
  });
  void spkL;
  void blockSize;

  // Start at page 1, nothing selected, nothing to undo.
  setState({ pageId: pg1, selection: [], selectedPorts: [], past: [], pastLog: [], future: [], futureLog: [], dirty: false, toasts: [] });
}
