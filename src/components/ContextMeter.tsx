import { useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { contextTrend, validUsage } from '../contextTrend';
import type { ContextSample, ContextUsage } from '../types';

const tokens = new Intl.NumberFormat('en-US');
const axis = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const percent = (used: number, capacity: number) => Math.round(100 * used / capacity) + '%';
type Trend = ReturnType<typeof contextTrend>;

function Curve({ trend, small = false }: { trend: Trend; small?: boolean }) {
  const gradient = useId();
  return <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none"
    className={small ? 'h-4 w-14 shrink-0 overflow-visible' : 'absolute inset-0 size-full overflow-visible'}>
    <defs>
      <linearGradient id={gradient} x2="0" y2="1">
        <stop stopColor="#7555db" stopOpacity=".2" />
        <stop offset="1" stopColor="#7555db" stopOpacity=".02" />
      </linearGradient>
    </defs>
    <path d={trend.area} fill={`url(#${gradient})`} />
    <path d={trend.lines} fill="none" stroke="#7351cf" strokeWidth={small ? 1.5 : 2}
      strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    {trend.singles.map(point => <path key={point.seq} d={`M${point.x} ${point.y}h0`} stroke="#7351cf"
      strokeLinecap="round" strokeWidth={small ? 2 : 5} vectorEffect="non-scaling-stroke" />)}
    {trend.compactions.map(point => <path key={point.seq} d={`M${point.x} 0V100`}
      stroke="#c47609" strokeWidth={small ? 1 : 1.5} strokeDasharray={small ? undefined : '4 4'}
      vectorEffect="non-scaling-stroke" />)}
  </svg>;
}

function ContextChart({ trend }: { trend: Trend }) {
  const { points, ceiling, peak, compactions } = trend;
  const [selection, select] = useState<number | null>(null);
  const last = points.length - 1;
  const index = selection === null ? last : Math.max(0, points.findIndex(p => p.seq === selection));
  const active = points[index];
  const choose = (i: number) => select(i >= last ? null : points[Math.max(0, i)].seq);
  const locate = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    choose(Math.round(last * (event.clientX - rect.left) / rect.width));
  };
  const detail = active.compacted ? '压缩完成，等待下次测量'
    : active.tokens === null ? '占用待更新'
    : `${tokens.format(active.tokens)} / ${tokens.format(active.context_window)} tokens · ${percent(active.tokens, active.context_window)}`;
  const ticks = [...new Set([0, Math.round(last / 4), Math.round(last / 2), Math.round(3 * last / 4), last])];
  return <div className="mt-4 text-xs tabular-nums text-slate-600">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span className="flex items-center gap-1.5"><span aria-hidden className="w-4 border-t-2 border-violet-600" />占用量（tokens）</span>
      <span>峰值 <b className="font-semibold text-slate-900">{points.some(p => p.y !== null) ? tokens.format(peak) : '—'}</b></span>
      <span className="flex items-center gap-1.5"><span aria-hidden className="h-3 border-l-2 border-dashed border-amber-600" />压缩 {compactions.length} 次</span>
    </div>
    <div role="slider" tabIndex={0} aria-label="按记录查看上下文占用" aria-valuemin={1} aria-valuemax={points.length}
      aria-valuenow={index + 1} aria-valuetext={`第 ${index + 1} 条，${detail}`}
      className="relative mt-7 mr-3 mb-10 ml-12 h-44 cursor-crosshair touch-pan-y select-none outline-offset-4 focus-visible:outline-violet-500 sm:h-52"
      onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); locate(event); }}
      onPointerMove={locate}
      onKeyDown={event => {
        const moves: Record<string, number> = { Home: 0, End: last, ArrowRight: index + 1,
          ArrowUp: index + 1, ArrowLeft: index - 1, ArrowDown: index - 1 };
        if (!Object.hasOwn(moves, event.key)) return;
        event.preventDefault();
        choose(moves[event.key]);
      }}>
      {[0, 25, 50, 75, 100].map(y => <div aria-hidden key={y} style={{ top: y + '%' }}
        className="absolute w-full border-t border-slate-200">
        <span className="absolute right-full -translate-y-1/2 pr-2">{axis.format(ceiling * (1 - y / 100))}</span>
      </div>)}
      {ticks.map(i => <span aria-hidden key={points[i].seq} style={{ left: points[i].x + '%' }}
        className="absolute top-full mt-2 -translate-x-1/2">{i + 1}</span>)}
      <Curve trend={trend} />
      <span aria-hidden className="absolute inset-y-0 w-px bg-violet-400" hidden={active.compacted} style={{ left: active.x + '%' }} />
      {active.y !== null && <span aria-hidden style={{ left: active.x + '%', top: active.y + '%' }}
        className="absolute size-3 -translate-1/2 rounded-full border-2 border-white bg-violet-600 shadow-sm ring-2 ring-violet-200" />}
    </div>
    <div className="flex flex-wrap items-baseline justify-between gap-1 rounded-lg bg-slate-50 px-3 py-2.5">
      <span>第 {index + 1} 条{index === last && ' · 最新'}</span>
      <strong className={active.compacted ? 'text-amber-800' : 'text-slate-900'}>{detail}</strong>
    </div>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
      <span>最近 {points.length} 条记录 · {last > 0 ? '滑动或按 ← → 查看' : '有更多记录后显示趋势'}</span>
      {compactions.length > 0 && <button type="button" className="cursor-pointer font-medium text-violet-700 hover:underline"
        onClick={() => select((compactions.find(p => p.seq > active.seq) ?? compactions[0]).seq)}>定位压缩点</button>}
    </div>
  </div>;
}

export function ContextMeter({ usage, history }: { usage?: ContextUsage | null; history?: ContextSample[] }) {
  const trend = useMemo(() => contextTrend(history ?? []), [history]);
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  if (!validUsage(usage)) return null;
  const capacity = tokens.format(usage.context_window);
  const used = usage.tokens;
  const ratio = used === null ? null : 100 * used / usage.context_window;
  const label = used === null ? `${capacity} tokens · 占用待更新`
    : `${tokens.format(used)} / ${capacity} · ${percent(used, usage.context_window)}`;
  const meter = <>
    <svg aria-hidden="true" className="size-4 shrink-0 -rotate-90" viewBox="0 0 20 20" fill="none" strokeWidth="3">
      <circle cx="10" cy="10" r="8" stroke="currentColor" className="text-slate-200" />
      {ratio !== null && <circle cx="10" cy="10" r="8" stroke="currentColor" pathLength="100"
        strokeDasharray={`${Math.min(100, ratio)} 100`} className={ratio >= 90 ? 'text-amber-600' : 'text-violet-600'} />}
    </svg>
    <span>上下文 {label}</span>
  </>;
  const styles = 'inline-flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-slate-600';
  if (!trend.points.length) return <span className={styles}>{meter}</span>;
  return <>
    <button type="button" aria-label={`查看上下文变化曲线，当前 ${label}`} aria-haspopup="dialog"
      className={styles + ' cursor-pointer rounded-md px-1 py-1 hover:bg-violet-50 focus-visible:outline-violet-500'}
      onClick={() => setOpen(true)}>
      {meter}
      <span className="inline-flex items-center gap-1 text-violet-700">
        {trend.points.length > 1 && <Curve trend={trend} small />}
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3" fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="m4 6 4 4 4-4" />
        </svg>
      </span>
    </button>
    {open && createPortal(
      <dialog ref={element => { dialog.current = element; if (element && !element.open) element.showModal(); }}
        aria-labelledby={title} onClose={() => setOpen(false)}
        onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}
        className="m-auto w-[min(36rem,94vw)] rounded-2xl bg-white text-slate-900 shadow-xl backdrop:bg-slate-950/30">
        <div className="p-4 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <h2 id={title} className="text-base font-semibold">上下文变化曲线</h2>
            <button type="button" aria-label="关闭曲线" className="grid size-8 cursor-pointer place-items-center rounded-full text-slate-500 hover:bg-slate-100"
              onClick={() => dialog.current?.close()}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path d="m3 3 10 10M13 3 3 13" />
              </svg>
            </button>
          </div>
          <div className="mt-1 text-sm tabular-nums text-violet-700">当前 {label}</div>
          <ContextChart trend={trend} />
        </div>
      </dialog>, document.body)}
  </>;
}
