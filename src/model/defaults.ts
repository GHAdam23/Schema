import type { PageSizeId, PresetSizeId, StrokeStyle } from './types';

export const PAGE_SIZES: Record<PresetSizeId, { label: string; w: number; h: number }> = {
  letter: { label: 'Letter 8.5×11', w: 792, h: 612 },
  legal: { label: 'Legal 8.5×14', w: 1008, h: 612 },
  tabloid: { label: 'Tabloid 11×17', w: 1224, h: 792 },
  ansiC: { label: 'ANSI C 17×22', w: 1584, h: 1224 },
  ansiD: { label: 'ANSI D 22×34', w: 2448, h: 1584 },
  archD: { label: 'ARCH D 24×36', w: 2592, h: 1728 },
  a4: { label: 'A4', w: 841.89, h: 595.28 },
  a3: { label: 'A3', w: 1190.55, h: 841.89 },
};

/** Every choice of the page size pickers, in menu order. */
export const PAGE_SIZE_CHOICES: { id: PageSizeId; label: string }[] = [
  ...(Object.entries(PAGE_SIZES) as [PresetSizeId, { label: string }][]).map(([id, v]) => ({ id, label: v.label })),
  { id: 'custom', label: 'Custom…' },
  { id: 'infinite', label: 'Infinite (screen only)' },
];

export const PAGE_MARGIN = 18;

export const DEFAULT_SIGNAL_TYPES = ['SDI', 'RF', 'HDMI', 'DVI', 'DP', 'HDBT', 'NDI', 'AUDIO', 'AES/EBU', 'DANTE', 'MADI', 'DATA', 'FIBER', 'GPIO', 'USB', 'POWER'];

/** The list before Phase 3 round 1 (a stored preference equal to it is updated to the new defaults). */
export const OLD_DEFAULT_SIGNAL_TYPES = ['HDSDI', '12GSDI', 'HDMI', 'DVI', 'DP', 'HDBT', 'AUDIO', 'AES', 'DANTE', 'DATA', 'FIBER', 'RS232', 'GPIO', 'USB', 'AC'];

export const DEFAULT_LINE: StrokeStyle = { color: '#000000', width: 0.75, dash: 'solid' };
export const DEFAULT_BLOCK_BORDER: StrokeStyle = { color: '#000000', width: 1, dash: 'solid' };
export const DEFAULT_RECT_BORDER: StrokeStyle = { color: '#000000', width: 1, dash: 'solid' };

export function dashArray(style: StrokeStyle): number[] {
  const w = Math.max(style.width, 0.5);
  if (style.dash === 'dashed') return [w * 5, w * 3];
  if (style.dash === 'dotted') return [w, w * 2];
  return [];
}
