import { useId, useMemo, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import type { Counter, Driver, LatencyBucket, Mode } from '../types';
import { formatNumber } from '../api';

interface LatencyHistogramProps {
  streams: Counter[];
  mode: Mode;
  source: Driver;
  compact?: boolean;
  focusPgId?: number | null;
}

type YScale = 'linear' | 'log';

const FULL_W = 820;
const FULL_H = 248;
const COMPACT_W = 720;
const COMPACT_H = 184;

function formatUs(val: number | null | undefined, digits = 1): string {
  if (val == null || Number.isNaN(val)) return '—';
  if (val >= 10_000) return `${(val / 1000).toFixed(1)} ms`;
  if (val >= 1_000) return `${(val / 1000).toFixed(2)} ms`;
  return `${new Intl.NumberFormat('en', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(val)} µs`;
}

function formatBound(us: number): string {
  if (us >= 1000) {
    const ms = us / 1000;
    return Number.isInteger(ms) ? `${ms}ms` : `${ms.toFixed(1)}ms`;
  }
  return String(us);
}

function formatBucketLabel(b: LatencyBucket): string {
  if (b.start_us === 0) return `<${formatBound(b.end_us)}`;
  return `${formatBound(b.start_us)}–${formatBound(b.end_us)}`;
}

function formatBucketTitle(b: LatencyBucket): string {
  if (b.start_us === 0) return `0–${formatUs(b.end_us, 0)}`;
  const unitEnd = b.end_us >= 1000 ? `${b.end_us / 1000} ms` : `${b.end_us} µs`;
  const unitStart = b.start_us >= 1000 ? `${b.start_us / 1000} ms` : `${b.start_us}`;
  return `${unitStart}–${unitEnd}`;
}

function formatCountTick(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(n));
}

function markerPositionX(
  valueUs: number | null | undefined,
  buckets: LatencyBucket[],
  padLeft: number,
  slotW: number,
): number | null {
  if (valueUs == null || Number.isNaN(valueUs) || buckets.length === 0) return null;
  for (let i = 0; i < buckets.length; i += 1) {
    const b = buckets[i];
    if (valueUs <= b.end_us) {
      const span = Math.max(1, b.end_us - b.start_us);
      const frac = Math.max(0, Math.min(1, (valueUs - b.start_us) / span));
      return padLeft + i * slotW + frac * slotW;
    }
  }
  return padLeft + buckets.length * slotW;
}

export default function LatencyHistogram({
  streams,
  mode,
  source,
  compact = false,
  focusPgId = null,
}: LatencyHistogramProps) {
  const gradId = useId().replace(/:/g, '');
  const barGradId = `trex-hist-bar-${gradId}`;
  const tailGradId = `trex-hist-tail-${gradId}`;
  const [selectedPg, setSelectedPg] = useState<number | null>(focusPgId);
  const [scale, setScale] = useState<YScale>('linear');
  const [showCdf, setShowCdf] = useState(true);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const stlStreams = useMemo(
    () => (mode === 'STL' ? streams.filter((s) => s.pg_id != null) : []),
    [mode, streams],
  );

  const activeStream = useMemo(() => {
    if (compact) return stlStreams[0] ?? streams[0] ?? null;
    if (stlStreams.length === 0) return null;
    if (selectedPg != null) {
      const exact = stlStreams.find((s) => s.pg_id === selectedPg);
      if (exact) return exact;
    }
    return (
      stlStreams.find((s) => s.latency !== false && (s.latency_samples ?? 0) > 0) ??
      stlStreams.find((s) => s.latency !== false) ??
      stlStreams[0]
    );
  }, [compact, selectedPg, stlStreams, streams]);

  if (mode !== 'STL') return null;

  const buckets = activeStream?.latency_histogram ?? [];
  const samples = activeStream?.latency_samples ?? 0;
  const latEnabled = activeStream ? activeStream.latency !== false : false;
  const p50 = activeStream?.latency_p50_us ?? null;
  const p95 = activeStream?.latency_p95_us ?? null;
  const p99 = activeStream?.latency_p99_us ?? null;
  const p999 = activeStream?.latency_p999_us ?? null;

  const activeBucket = hoverIdx !== null && buckets[hoverIdx] ? buckets[hoverIdx] : null;

  const W = compact ? COMPACT_W : FULL_W;
  const H = compact ? COMPACT_H : FULL_H;
  const padLeft = 54;
  const padRight = showCdf ? 46 : 18;
  const padTop = 36;
  const padBottom = 36;
  const plotW = W - padLeft - padRight;
  const plotH = H - padTop - padBottom;

  const maxCount = Math.max(1, ...buckets.map((b) => b.count));
  const maxLog = Math.max(1, Math.ceil(Math.log10(maxCount + 1)));

  const yForCount = (count: number) => {
    if (scale === 'log') {
      const ratio = Math.log10(Math.max(0, count) + 1) / maxLog;
      return padTop + plotH - Math.max(0, Math.min(1, ratio)) * plotH;
    }
    const ratio = count / (maxCount * 1.12);
    return padTop + plotH - Math.max(0, Math.min(1, ratio)) * plotH;
  };

  const yForPct = (pct: number) => padTop + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;

  const yTicks = useMemo(() => {
    if (scale === 'log') {
      const ticks: number[] = [];
      for (let exp = 0; exp <= maxLog; exp += 1) {
        ticks.push(10 ** exp);
      }
      return ticks;
    }
    const ceiling = maxCount * 1.12;
    return [0, ceiling / 3, (ceiling * 2) / 3, ceiling];
  }, [maxCount, maxLog, scale]);

  const slotW = buckets.length > 0 ? plotW / buckets.length : plotW;
  const barW = Math.max(8, Math.min(48, slotW * 0.68));
  const barOffset = (slotW - barW) / 2;

  const cdfPoints = useMemo(() => {
    if (!showCdf || buckets.length === 0) return '';
    return buckets
      .map((b, i) => {
        const cx = padLeft + i * slotW + slotW / 2;
        const cy = yForPct(b.cum_pct);
        return `${cx.toFixed(1)},${cy.toFixed(1)}`;
      })
      .join(' ');
  }, [buckets, padLeft, plotH, padTop, showCdf, slotW]);

  // Compute non-overlapping horizontal marker positions for p50 / p95 / p99
  const markers = useMemo(() => {
    if (buckets.length === 0) return [];
    const raw = [
      { key: 'p50', label: 'p50', val: p50, color: 'var(--good)' },
      { key: 'p95', label: 'p95', val: p95, color: 'var(--rx)' },
      { key: 'p99', label: 'p99', val: p99, color: 'var(--warn)' },
    ]
      .map((m) => ({ ...m, x: markerPositionX(m.val, buckets, padLeft, slotW) }))
      .filter((m): m is typeof m & { x: number } => m.x !== null);

    // Stack colliding labels cleanly into up to 3 vertical tiers without clipping
    const placed: Array<(typeof raw)[number] & { tier: number; labelY: number }> = [];
    for (const m of raw) {
      let tier = 0;
      while (placed.some((p) => p.tier === tier && Math.abs(p.x - m.x) < 30)) {
        tier += 1;
      }
      placed.push({ ...m, tier, labelY: padTop - 6 - tier * 11 });
    }
    return placed;
  }, [buckets, p50, p95, p99, padLeft, padTop, slotW]);

  const kpis = [
    { label: 'Min', value: formatUs(activeStream?.latency_min_us), emphasis: false },
    { label: 'Avg', value: formatUs(activeStream?.latency_us), emphasis: false },
    { label: 'p50', value: formatUs(p50), emphasis: false },
    { label: 'p95', value: formatUs(p95), emphasis: false },
    { label: 'p99', value: formatUs(p99), emphasis: true },
    { label: 'p99.9', value: formatUs(p999), emphasis: true },
    { label: 'Max', value: formatUs(activeStream?.latency_max_us), emphasis: false },
    { label: 'Last Max', value: formatUs(activeStream?.latency_last_max_us), emphasis: false },
    { label: 'Jitter', value: formatUs(activeStream?.jitter_us), emphasis: false },
    {
      label: 'Samples',
      value: samples > 0 ? formatNumber(samples, 1, 0) : '—',
      emphasis: false,
    },
  ];

  const errs = activeStream?.latency_errors ?? {};
  const seqDropped = activeStream?.seq_dropped ?? null;
  const ooo = typeof errs.out_of_order === 'number' ? errs.out_of_order : 0;
  const dup = typeof errs.dup === 'number' ? errs.dup : 0;

  const chartContent = (
    <>
      <div className="hist-kpi-strip" role="list" aria-label="PG latency percentiles and summary">
        {kpis.map((item) => (
          <div
            key={item.label}
            role="listitem"
            className={`hist-kpi ${item.emphasis ? 'emphasis' : ''}`}
          >
            <span className="hist-kpi-label">{item.label}</span>
            <strong className="mono hist-kpi-value">{item.value}</strong>
          </div>
        ))}
      </div>

      {!activeStream ? (
        <div className="chart-empty hist-empty">
          <BarChart3 size={22} aria-hidden="true" />
          <strong>No compiled STL streams</strong>
          <p>Compile an STL profile with latency enabled to collect per-PG latency histograms.</p>
        </div>
      ) : !latEnabled ? (
        <div className="chart-empty hist-empty">
          <BarChart3 size={22} aria-hidden="true" />
          <strong>Latency tracking is off on PG {activeStream.pg_id}</strong>
          <p>
            Enable <code>LAT</code> on this stream in the Traffic Matrix and recompile to collect
            per-PG latency histograms and percentiles.
          </p>
        </div>
      ) : buckets.length === 0 ? (
        <div className="chart-empty hist-empty">
          <BarChart3 size={22} aria-hidden="true" />
          <strong>Awaiting latency samples on PG {activeStream.pg_id}</strong>
          <p>
            Start an STL run so tagged latency frames are received; TRex populates logarithmic
            microsecond histogram buckets automatically.
          </p>
        </div>
      ) : (
        <div className="hist-canvas-wrap">
          <div className="hist-readout mono" aria-live="polite">
            {activeBucket ? (
              <>
                <span className="hist-readout-range">{formatBucketTitle(activeBucket)}</span>
                <span>
                  Count <strong>{formatNumber(activeBucket.count, 1, 0)}</strong> pkts
                </span>
                <span>
                  Share <strong>{activeBucket.pct.toFixed(2)}%</strong>
                </span>
                <span>
                  Cumulative ≤ {formatBound(activeBucket.end_us)}
                  {activeBucket.end_us < 1000 ? ' µs' : ''}:{' '}
                  <strong>{activeBucket.cum_pct.toFixed(2)}%</strong>
                </span>
              </>
            ) : (
              <span className="text-muted">
                Hover or focus a bucket bar to inspect exact packet count, share, and cumulative
                CDF · {buckets.length} non-empty TRex bins
              </span>
            )}
          </div>

          <svg
            className="hist-svg"
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={`Latency histogram for PG ${activeStream.pg_id} (${activeStream.name ?? 'stream'})`}
            onMouseLeave={() => setHoverIdx(null)}
          >
            <defs>
              <linearGradient id={barGradId} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="var(--tx)" stopOpacity="0.92" />
                <stop offset="100%" stopColor="var(--tx)" stopOpacity="0.45" />
              </linearGradient>
              <linearGradient id={tailGradId} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="var(--warn)" stopOpacity="0.95" />
                <stop offset="100%" stopColor="var(--warn)" stopOpacity="0.48" />
              </linearGradient>
            </defs>

            {/* Horizontal gridlines and left Y-axis count ticks */}
            {yTicks.map((tick, idx) => {
              const y = yForCount(tick);
              return (
                <g key={`${tick}-${idx}`}>
                  <line
                    x1={padLeft}
                    x2={W - padRight}
                    y1={y}
                    y2={y}
                    stroke="var(--line)"
                    strokeDasharray={idx === 0 ? undefined : '3 4'}
                  />
                  <text x={padLeft - 8} y={y + 4} textAnchor="end" className="axis">
                    {formatCountTick(tick)}
                  </text>
                </g>
              );
            })}

            <text x={8} y={13} textAnchor="start" className="axis">
              {scale === 'log' ? 'pkts (log)' : 'pkts'}
            </text>

            {/* Right-hand CDF axis */}
            {showCdf && (
              <>
                {[0, 25, 50, 75, 100].map((pct) => {
                  const y = yForPct(pct);
                  return (
                    <text key={pct} x={W - padRight + 8} y={y + 4} textAnchor="start" className="axis">
                      {pct}%
                    </text>
                  );
                })}
                <text x={W - padRight + 8} y={13} textAnchor="start" className="axis">
                  CDF
                </text>
              </>
            )}

            {/* Bucket bars */}
            {buckets.map((b, i) => {
              const x = padLeft + i * slotW + barOffset;
              const y = yForCount(b.count);
              const barH = Math.max(2, padTop + plotH - y);
              const isTail = p99 != null && b.end_us >= p99 && b.cum_pct >= 98.5;
              const isHovered = hoverIdx === i;
              const labelStep = buckets.length <= 10 ? 1 : buckets.length <= 18 ? 2 : 3;
              const isLast = i === buckets.length - 1;
              const nearLast = buckets.length - 1 - i < labelStep && !isLast;
              const showLabel = isLast || (i % labelStep === 0 && !nearLast);
              return (
                <g
                  key={b.start_us}
                  className={`hist-bar-group ${isHovered ? 'hovered' : ''}`}
                  tabIndex={0}
                  role="graphics-symbol"
                  aria-label={`${formatBucketTitle(b)}: ${b.count} packets (${b.pct.toFixed(2)}%, cumulative ${b.cum_pct.toFixed(2)}%)`}
                  onMouseEnter={() => setHoverIdx(i)}
                  onFocus={() => setHoverIdx(i)}
                  onBlur={() => setHoverIdx((cur) => (cur === i ? null : cur))}
                >
                  {/* Full-height invisible hit target for easy hover */}
                  <rect
                    x={padLeft + i * slotW}
                    y={padTop}
                    width={slotW}
                    height={plotH}
                    fill={isHovered ? 'var(--raised)' : 'transparent'}
                    opacity={isHovered ? 0.45 : 1}
                  />
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={barH}
                    rx={3}
                    fill={isTail ? `url(#${tailGradId})` : `url(#${barGradId})`}
                    stroke={isHovered ? 'var(--text)' : isTail ? 'var(--warn)' : 'var(--tx)'}
                    strokeWidth={isHovered ? 1.5 : 0.8}
                  />
                  {showLabel && (
                    <text
                      x={padLeft + i * slotW + slotW / 2}
                      y={H - 12}
                      textAnchor="middle"
                      className="axis"
                    >
                      {formatBucketLabel(b)}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Percentile vertical reference lines */}
            {markers.map((m) => (
              <g key={m.key} pointerEvents="none">
                <line
                  x1={m.x}
                  x2={m.x}
                  y1={padTop}
                  y2={padTop + plotH}
                  stroke={m.color}
                  strokeWidth="1.4"
                  strokeDasharray="4 3"
                />
                <text
                  x={m.x}
                  y={m.labelY}
                  textAnchor="middle"
                  className="hist-marker-label"
                  fill={m.color}
                >
                  {m.label}
                </text>
              </g>
            ))}

            {/* Cumulative Distribution Function (CDF) overlay */}
            {showCdf && buckets.length > 0 && (
              <g pointerEvents="none">
                <polyline
                  points={cdfPoints}
                  fill="none"
                  stroke="var(--rx)"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                {buckets.map((b, i) => (
                  <circle
                    key={`cdf-${b.start_us}`}
                    cx={padLeft + i * slotW + slotW / 2}
                    cy={yForPct(b.cum_pct)}
                    r={hoverIdx === i ? 4 : 2.5}
                    fill="var(--rx)"
                    stroke="var(--panel)"
                    strokeWidth="1"
                  />
                ))}
              </g>
            )}
          </svg>
        </div>
      )}
    </>
  );

  if (compact) {
    return (
      <div className="hist-inline-card">
        <div className="hist-inline-head">
          <div>
            <strong>
              Latency distribution · PG {activeStream?.pg_id ?? '—'} ({activeStream?.name ?? 'Stream'})
            </strong>
            <small className="hist-subnote">
              Percentiles interpolated from TRex logarithmic µs histogram buckets
            </small>
          </div>
          <div className="hist-controls">
            <div className="segmented chart-mode-seg" role="group" aria-label="Histogram Y-axis scale">
              <button
                type="button"
                className={scale === 'linear' ? 'active' : ''}
                aria-pressed={scale === 'linear'}
                onClick={() => setScale('linear')}
              >
                Linear
              </button>
              <button
                type="button"
                className={scale === 'log' ? 'active' : ''}
                aria-pressed={scale === 'log'}
                onClick={() => setScale('log')}
              >
                Log
              </button>
            </div>
            <button
              type="button"
              className={`button tiny ${showCdf ? 'active-chip' : ''}`}
              aria-pressed={showCdf}
              onClick={() => setShowCdf((v) => !v)}
            >
              CDF
            </button>
          </div>
        </div>
        {chartContent}
      </div>
    );
  }

  return (
    <section className="panel hist-panel" aria-label="Per-PG latency histogram">
      <div className="section-head">
        <div className="section-title">
          <span className="eyebrow">
            04B · LATENCY DISTRIBUTION / {source === 'demo' ? 'SYNTHETIC DEMO' : 'LIVE TRex SDK'}
          </span>
          <h2>Per-PG Latency Histogram</h2>
        </div>

        <div className="chart-toolbar">
          <div className="segmented chart-mode-seg" role="group" aria-label="Histogram Y-axis scale">
            <button
              type="button"
              className={scale === 'linear' ? 'active' : ''}
              aria-pressed={scale === 'linear'}
              onClick={() => setScale('linear')}
              title="Linear packet count Y-axis"
            >
              Linear
            </button>
            <button
              type="button"
              className={scale === 'log' ? 'active' : ''}
              aria-pressed={scale === 'log'}
              onClick={() => setScale('log')}
              title="Logarithmic Y-axis — reveals rare tail-latency outliers"
            >
              Log
            </button>
          </div>

          <button
            type="button"
            className={`button small ${showCdf ? 'active-chip' : ''}`}
            aria-pressed={showCdf}
            onClick={() => setShowCdf((v) => !v)}
            title="Overlay cumulative distribution curve (0–100%)"
          >
            CDF
          </button>
        </div>
      </div>

      {stlStreams.length > 0 && (
        <div className="hist-pg-bar" role="tablist" aria-label="Select Packet Group">
          {stlStreams.map((s) => {
            const isSelected = activeStream?.pg_id === s.pg_id;
            const disabled = s.latency === false;
            return (
              <button
                key={s.pg_id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`hist-pg-pill ${isSelected ? 'active' : ''} ${disabled ? 'muted' : ''}`}
                onClick={() => {
                  setSelectedPg(s.pg_id ?? null);
                  setHoverIdx(null);
                }}
              >
                <span className="mono">PG {s.pg_id}</span>
                <span className="hist-pg-name">{s.name ?? `Stream ${s.id}`}</span>
                <span className="mono hist-pg-meta">
                  {disabled
                    ? 'LAT OFF'
                    : s.latency_p99_us != null
                      ? `p99 ${formatUs(s.latency_p99_us)}`
                      : 'No Rx'}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="hist-body">{chartContent}</div>

      <div className="section-foot">
        <span>
          Percentiles (p50/p95/p99/p99.9) are interpolated from Cisco TRex logarithmic microsecond
          histogram buckets · — means unavailable
        </span>
        <span className="mono">
          {activeStream && latEnabled
            ? `PG ${activeStream.pg_id} · Tx P${activeStream.port ?? '—'}${
                seqDropped != null ? ` · Seq drops ${seqDropped}` : ''
              }${ooo > 0 ? ` · OoO ${ooo}` : ''}${dup > 0 ? ` · Dup ${dup}` : ''}`
            : 'Enable LAT on STL streams to measure'}
        </span>
      </div>
    </section>
  );
}
