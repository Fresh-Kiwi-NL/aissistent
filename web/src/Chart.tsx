import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Block } from './api';
import { locale, t } from './i18n';

type Data = Extract<Block, { type: 'chart' }>;
const HEIGHT = 200, TOP = 12, BOTTOM = 26;

/** Round steps for the axis, about four of them. */
function stepsOf(low: number, high: number) {
  const rough = (high - low) / 4 || Math.abs(high) / 4 || 1, power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough * 0.999)!;
  const from = Math.floor(low / step + 1e-9), to = Math.max(from + 1, Math.ceil(high / step - 1e-9));
  return Array.from({ length: to - from + 1 }, (_, i) => Number(((from + i) * step).toPrecision(12)));
}
const withUnit = (text: string, unit = '') => (!unit ? text : /^[€$£¥₹₽]$/.test(unit) ? `${unit}${text}`.replace(/^(.)([-−])/, '$2$1') : unit === '%' ? `${text}%` : `${text} ${unit}`);

/** Lines or columns, drawn from the values themselves. Tapping, moving over it or the arrow keys show the values of one moment. */
export function Chart({ data }: { data: Data }) {
  const { labels, series, unit, kind } = data;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number>();
  useLayoutEffect(() => {
    const watch = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  const values = series.flatMap((s) => s.values).filter((v) => v !== null);
  const low = Math.min(...values), high = Math.max(...values);
  // Columns are compared by their length, so they always start at zero.
  const ticks = kind === 'bar' ? stepsOf(Math.min(0, low), Math.max(0, high)) : stepsOf(low, high);
  const [first, last] = [ticks[0], ticks.at(-1)!];
  const short = new Intl.NumberFormat(locale(), Math.max(Math.abs(first), Math.abs(last)) >= 10_000 ? { notation: 'compact', maximumFractionDigits: 2 } : { maximumFractionDigits: 6 });
  const full = new Intl.NumberFormat(locale(), { maximumFractionDigits: 6 });
  const names = ticks.map((n) => withUnit(short.format(n), unit));
  const left = Math.max(...names.map((n) => n.length)) * 7 + 10, right = kind === 'line' ? 8 : 0;
  const room = Math.max(1, width - left - right), band = room / labels.length;
  const x = (i: number) => (kind === 'bar' ? left + (i + 0.5) * band : left + (i / (labels.length - 1)) * room);
  const y = (n: number) => TOP + (1 - (n - first) / (last - first)) * (HEIGHT - TOP - BOTTOM);
  // As many labels as fit beside each other, always with the first.
  const every = Math.max(1, Math.ceil((Math.max(...labels.map((l) => l.length)) * 7 + 14) / (kind === 'bar' ? band : room / (labels.length - 1))));
  const thick = Math.max(1, Math.min(24, (band * 0.72 - 2 * (series.length - 1)) / series.length));

  const point = (e: PointerEvent) => {
    const from = e.currentTarget.getBoundingClientRect().left, i = kind === 'bar' ? Math.floor((e.clientX - from - left) / band) : Math.round(((e.clientX - from - left) / room) * (labels.length - 1));
    setAt(Math.max(0, Math.min(labels.length - 1, i)));
  };
  const key = (e: KeyboardEvent) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (e.key === 'Escape') setAt(undefined);
    if (!move) return;
    e.preventDefault();
    setAt((now) => (now === undefined ? (move > 0 ? 0 : labels.length - 1) : Math.max(0, Math.min(labels.length - 1, now + move))));
  };
  /** A value that is missing makes a gap, never a line to a value that nobody knows. */
  const line = (all: (number | null)[]) => all.map((v, i) => (v === null ? '' : `${i && all[i - 1] !== null ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`)).join('');
  const column = (v: number, i: number, s: number) => {
    const from = x(i) - (thick * series.length + 2 * (series.length - 1)) / 2 + s * (thick + 2), base = y(0), end = y(v), round = Math.min(4, thick / 2, Math.abs(end - base)), way = end < base ? 1 : -1;
    return `M${from} ${base}V${end + way * round}Q${from} ${end} ${from + round} ${end}H${from + thick - round}Q${from + thick} ${end} ${from + thick} ${end + way * round}V${base}Z`;
  };
  return <div className="chart">
    {series.length > 1 && <ul className="legend">{series.map((s, i) => <li key={i}><i className={`s${i} ${kind}`} /><bdi>{s.name}</bdi></li>)}</ul>}
    <div ref={box} className="plot" dir="ltr">
      {width > 0 && <svg width={width} height={HEIGHT} role="img" tabIndex={0} aria-label={`${data.title ?? series[0].name}. ${labels[0]} – ${labels.at(-1)}`} onPointerMove={point} onPointerDown={point} onPointerLeave={(e) => { if (e.pointerType === 'mouse') setAt(undefined); }} onBlur={() => setAt(undefined)} onKeyDown={key}>
        {ticks.map((n, i) => <g key={n}><line className={n === 0 && kind === 'bar' ? 'zero' : 'rule'} x1={left} x2={width} y1={y(n)} y2={y(n)} /><text x={left - 8} y={y(n)} textAnchor="end" dominantBaseline="central">{names[i]}</text></g>)}
        {labels.map((l, i) => i % every === 0 && <text key={i} x={x(i)} y={HEIGHT - 6} textAnchor={kind === 'bar' ? 'middle' : i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle'}>{l}</text>)}
        {at !== undefined && kind === 'line' && <line className="cross" x1={x(at)} x2={x(at)} y1={TOP} y2={HEIGHT - BOTTOM} />}
        {series.map((s, n) => (kind === 'bar'
          ? <g key={n} className={`s${n}`}>{s.values.map((v, i) => v !== null && v !== 0 && <path key={i} className={at !== undefined && at !== i ? 'column away' : 'column'} d={column(v, i, n)} />)}</g>
          : <g key={n} className={`s${n}`}><path className="line" d={line(s.values)} />
            {s.values.map((v, i) => v !== null && (i === (at ?? s.values.findLastIndex((w) => w !== null)) || (s.values[i - 1] ?? null) === null && (s.values[i + 1] ?? null) === null) && <circle key={i} cx={x(i)} cy={y(v)} r="4.5" />)}</g>))}
      </svg>}
      {at !== undefined && <div className="tip" role="status" style={{ [x(at) > width / 2 ? 'right' : 'left']: x(at) > width / 2 ? width - x(at) + 12 : x(at) + 12 }}>
        <small dir="auto">{labels[at]}</small>{series.map((s, i) => <p key={i}><i className={`s${i} line`} /><b>{s.values[at] === null ? '–' : withUnit(full.format(s.values[at]!), unit)}</b>{series.length > 1 && <bdi>{s.name}</bdi>}</p>)}
      </div>}
    </div>
    <details><summary className="quiet">{t('Show the numbers')}</summary><div className="scroll" tabIndex={0}><table>
      <thead><tr><th />{series.map((s, i) => <th key={i} dir="auto">{s.name}</th>)}</tr></thead>
      <tbody>{labels.map((l, i) => <tr key={i}><td dir="auto">{l}</td>{series.map((s, n) => <td key={n}>{s.values[i] === null ? '–' : withUnit(full.format(s.values[i]!), unit)}</td>)}</tr>)}</tbody>
    </table></div></details>
  </div>;
}
