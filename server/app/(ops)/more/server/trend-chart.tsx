'use client';
import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Trend } from '@/lib/health/types';
import s from './health.module.css';

const W = 300;
const H = 80;

/** The last 24 hours of one percentage. Point at it, or focus it and use the arrow keys, to read any moment. */
export function TrendChart({ title, now, points, detail }: { title: string; now: number | null; points: Trend; detail?: string }) {
  const [at, setAt] = useState<number | null>(null);
  const last = points.length - 1;
  const x = (i: number) => (last > 0 ? (i / last) * W : 0);
  const y = (p: number) => H - (p / 100) * H;
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.pct).toFixed(1)}`).join('');
  const picked = at !== null ? points[Math.min(at, last)] : undefined;
  const peak = points.reduce((m, p) => Math.max(m, p.pct), 0);

  function point(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(last, Math.round(((e.clientX - box.left) / box.width) * last))));
  }
  function key(e: KeyboardEvent) {
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    setAt((i) => Math.max(0, Math.min(last, (i ?? last) + step)));
  }

  return (
    <div className={s.chart}>
      <div className={s.chartHead}>
        <span className={s.chartTitle}>{title}</span>
        <span className={s.big}>{picked ? `${picked.pct}%` : now === null ? '—' : `${Math.round(now)}%`}</span>
        <span className={s.muted} aria-live="polite">{picked ? picked.label : detail ?? 'Now'}</span>
      </div>
      {last > 0 ? (
        <>
          <svg
            className={s.plot} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" tabIndex={0} role="img"
            aria-label={`${title}, last 24 hours. Highest ${peak}%. Use the left and right arrow keys to read each moment.`}
            onPointerMove={point} onPointerDown={point} onPointerLeave={() => setAt(null)}
            onKeyDown={key} onBlur={() => setAt(null)}
          >
            {[0, 50, 100].map((g) => <line key={g} className={s.grid} x1={0} x2={W} y1={y(g)} y2={y(g)} />)}
            <path className={s.area} d={`${line}L${W} ${H}L0 ${H}Z`} />
            <path className={s.line} d={line} />
            {at !== null && <line className={s.cross} x1={x(Math.min(at, last))} x2={x(Math.min(at, last))} y1={0} y2={H} />}
          </svg>
          <div className={s.axis} aria-hidden><span>24 h ago</span><span>Highest {peak}%</span><span>Now</span></div>
        </>
      ) : (
        <p className={s.muted}>No history yet.</p>
      )}
    </div>
  );
}
