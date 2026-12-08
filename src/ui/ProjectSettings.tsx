// Project settings (saved in the project): signal types, signal colours, text sizes (with per-page overrides), fonts.
import { currentPage, nextLabel, setState, updateProject, useStore } from '../state/store';
import { setTextSizes } from '../state/actions';
import { projectTextSizes, textSizesFor } from '../model/textSizes';
import type { TextSizes } from '../model/types';
import { Group, NumberField } from './controls';
import { FontSettings } from './FontSettings';

/** Project-wide settings: signal types, signal colours, fonts. */
export function ProjectSettingsBody() {
  const s = useStore((st) => st);
  const nStyles = Object.keys(s.project.signalStyles ?? {}).length;
  return (
    <>
      <Group title="Signal types">
        <div className="muted small">
          {(s.project.signalTypes ?? s.prefs.signalTypes).join(', ')}
        </div>
        <button onClick={() => setState({ modal: { kind: 'signalTypes', scope: 'project' } })}>Edit this project's signal types…</button>
      </Group>
      <Group title="Signal colours">
        <label className="check">
          <input
            type="checkbox"
            checked={!!s.project.signalColors}
            onChange={(e) => {
              if (e.target.checked && !nStyles) {
                setState({ modal: { kind: 'signalColors' } });
                return;
              }
              nextLabel(e.target.checked ? 'Colour lines by signal type' : 'Black lines');
              updateProject((d) => void (d.signalColors = e.target.checked));
            }}
          />{' '}
          Colour lines by signal type
        </label>
        <button onClick={() => setState({ modal: { kind: 'signalColors' } })}>Edit colours…{nStyles ? ` (${nStyles} set)` : ''}</button>
      </Group>
      <TextSizeSettings />
      <FontSettings />
    </>
  );
}


const SIZE_ROWS: [keyof TextSizes, string, string][] = [
  ['line', 'Line labels', 'Cable labels on lines and snakes (all lines on the page follow)'],
  ['block', 'Blocks', 'Port rows of blocks at 100% (header and footer in proportion). Changing it resizes the blocks on the page; each keeps its own %'],
  ['text', 'New text', 'Text boxes, rectangles and shapes added from now on (each can still be changed)'],
];

/** Default text sizes: project-wide, and overrides for the current page. */
function TextSizeSettings() {
  const project = useStore((st) => st.project);
  const page = useStore((st) => currentPage(st));
  const proj = projectTextSizes(project);
  const eff = textSizesFor(project, page);
  return (
    <Group title="Text sizes (pt)">
      <table className="sizes">
        <thead>
          <tr>
            <th />
            <th>Project</th>
            <th>This page ({page.name})</th>
          </tr>
        </thead>
        <tbody>
          {SIZE_ROWS.map(([k, label, tip]) => (
            <tr key={k} title={tip}>
              <td>{label}</td>
              <td>
                <NumberField min={3} max={36} step={0.5} width={56} value={proj[k]} onCommit={(v) => setTextSizes(null, { [k]: v })} />
              </td>
              <td>
                <NumberField min={3} max={36} step={0.5} width={56} value={page.textSizes?.[k] ?? ''} placeholder={String(eff[k])} onCommit={(v) => setTextSizes(page.id, { [k]: v })} />
                {page.textSizes?.[k] !== undefined && (
                  <button className="small" title="Use the project's size on this page" onClick={() => setTextSizes(page.id, { [k]: null })}>
                    ×
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="muted small">A page size left empty uses the project's. Blocks at 100% have port text at the block size.</div>
    </Group>
  );
}
