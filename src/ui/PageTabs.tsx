import { getState, setState } from '../state/store';
import { useEffect, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { addPage, deletePage, duplicatePage, movePage, renamePage, setPage, setPageSize } from '../state/actions';
import { PAGE_SIZE_CHOICES } from '../model/defaults';
import { CUSTOM_MAX_IN, CUSTOM_MIN_IN, PT_PER_IN } from '../model/pageSize';
import type { PageSizeId } from '../model/types';

export function PageTabs() {
  const pages = useStore((s) => s.project.pages);
  const pageId = useStore((s) => s.pageId);
  const [editing, setEditing] = useState<string | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const cur = pages.find((p) => p.id === pageId) ?? pages[0];
  const viewing = useStore((s) => s.mode) === 'view';
  const scrollRef = useRef<HTMLDivElement>(null);
  // Keep the current page's tab in view when it changes (new page, Find, following a tag…).
  useEffect(() => {
    scrollRef.current?.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [pageId, pages.length]);
  // ‹ › arrows: shown only when the tabs don't all fit; each is greyed out at its end.
  const [arrows, setArrows] = useState({ show: false, left: false, right: false });
  const updateArrows = () => {
    const el = scrollRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const next = { show: max > 1, left: el.scrollLeft > 1, right: el.scrollLeft < max - 1 };
    setArrows((a) => (a.show === next.show && a.left === next.left && a.right === next.right ? a : next));
  };
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateArrows();
    const ro = new ResizeObserver(updateArrows);
    ro.observe(el);
    return () => ro.disconnect();
  });
  const scrollBy = (dir: 1 | -1) => {
    const el = scrollRef.current;
    if (el) el.scrollBy({ left: dir * Math.max(120, el.clientWidth * 0.7), behavior: 'smooth' });
  };

  return (
    <div className="pagetabs" onClick={() => setMenu(null)}>
      {/* Only the tabs scroll sideways when there are many pages; the size picker stays put. */}
      {arrows.show && (
        <button className="tabarrow" title="Scroll the page tabs left" disabled={!arrows.left} onClick={() => scrollBy(-1)}>
          ‹
        </button>
      )}
      <div
        className="pagetabs-scroll"
        ref={scrollRef}
        onScroll={updateArrows}
        // No scrollbar (it covered the tabs on macOS): the wheel / trackpad scrolls the tabs sideways.
        onWheel={(e) => {
          const el = e.currentTarget;
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY;
        }}
      >
      {pages.map((p, i) => (
        <div
          key={p.id}
          className={'tab' + (p.id === cur.id ? ' active' : '') + (overIdx === i && dragIdx !== null && dragIdx !== i ? ' dropover' : '')}
          draggable={!viewing && editing !== p.id}
          onDragStart={(e) => {
            setDragIdx(i);
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', String(i));
          }}
          onDragOver={(e) => {
            if (dragIdx === null) return;
            e.preventDefault();
            setOverIdx(i);
          }}
          onDrop={(e) => {
            e.preventDefault();
            if (dragIdx !== null && dragIdx !== i) movePage(dragIdx, i);
            setDragIdx(null);
            setOverIdx(null);
          }}
          onDragEnd={() => {
            setDragIdx(null);
            setOverIdx(null);
          }}
          onClick={() => setPage(p.id)}
          onDoubleClick={() => !viewing && setEditing(p.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            if (viewing) return;
            setPage(p.id);
            setMenu({ id: p.id, x: e.clientX, y: e.clientY });
          }}
          title={viewing ? p.name : 'Double-click to rename, drag to reorder, right-click for more'}
        >
          <span className="num">{i + 1}</span>
          {editing === p.id ? (
            <input
              autoFocus
              defaultValue={p.name}
              // The whole name is selected, so typing replaces it (e.g. a new page's "Page 9").
              onFocus={(e) => e.target.select()}
              onBlur={(e) => {
                renamePage(p.id, e.target.value.trim() || p.name);
                setEditing(null);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') setEditing(null);
              }}
            />
          ) : (
            <span>{p.name}</span>
          )}
        </div>
      ))}
      </div>
      {arrows.show && (
        <button className="tabarrow" title="Scroll the page tabs right" disabled={!arrows.right} onClick={() => scrollBy(1)}>
          ›
        </button>
      )}
      {/* Always in view, outside the scrolling tabs; the new page goes right after the current one. */}
      {!viewing && (
      <button
        className="tb addpage"
        title="Add a page after this one"
        onClick={() => {
          addPage();
          // Straight into naming it: the default name is selected, so just type.
          setEditing(getState().pageId);
        }}
      >
        +
      </button>
      )}
      <div className="spacer" />
      <label className="pagesize" title={cur.size === 'infinite' ? 'Infinite: no sheet or title block — the page grows with the drawing. Meant for the screen; a PDF gets one sheet the size of the drawing.' : 'Sheet size (landscape)'}>
        Size{' '}
        <select disabled={viewing} value={cur.size} onChange={(e) => setPageSize(cur.id, e.target.value as PageSizeId)}>
          {PAGE_SIZE_CHOICES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      {cur.size === 'custom' && cur.customSize && (
        <span className="pagesize custom-size" title={`Custom sheet in inches (${CUSTOM_MIN_IN}–${CUSTOM_MAX_IN})`}>
          <InchInput disabled={viewing} value={cur.customSize.w} onChange={(w) => setPageSize(cur.id, 'custom', { w, h: cur.customSize!.h })} />
          ×
          <InchInput disabled={viewing} value={cur.customSize.h} onChange={(h) => setPageSize(cur.id, 'custom', { w: cur.customSize!.w, h })} />
          in
        </span>
      )}
      {menu && (
        // Fixed to the window and opening upwards from the pointer, so it never sits inside the bar.
        <div className="ctxmenu page-ctxmenu" style={{ left: menu.x, bottom: window.innerHeight - menu.y + 4 }}>
          <button onClick={() => setEditing(menu.id)}>Rename</button>
          <button onClick={() => duplicatePage(menu.id)}>Duplicate</button>
          <button
            onClick={() => {
              setPage(menu.id);
              setState({ modal: { kind: 'projectSettings' } });
            }}
          >
            Text sizes…
          </button>
          <button
            onClick={() => {
              const p = pages.find((x) => x.id === menu.id);
              if (p && (p.objects.length === 0 || confirm(`Delete page "${p.name}"?`))) deletePage(menu.id);
            }}
          >
            Delete
          </button>
        </div>
      )}
    </div>
  );
}

/** A size in inches, stored in points; applied on Enter / leaving the field. */
function InchInput({ value, onChange, disabled }: { value: number; onChange: (pt: number) => void; disabled?: boolean }) {
  const shown = String(Math.round((value / PT_PER_IN) * 100) / 100);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const apply = () => {
    const v = parseFloat(text);
    if (!isFinite(v)) return setText(shown);
    const inches = Math.min(CUSTOM_MAX_IN, Math.max(CUSTOM_MIN_IN, v));
    const pt = Math.round(inches * PT_PER_IN * 100) / 100;
    if (pt !== value) onChange(pt);
    else setText(shown);
  };
  return (
    <input
      className="inch"
      disabled={disabled}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={apply}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}
