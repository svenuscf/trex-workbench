import { useEffect, useId, useMemo, useState } from 'react';
import { Activity, Pause, Play } from 'lucide-react';
import type { HistoryPoint, Mode, Snapshot, StreamSample } from '../types';
import { formatBitrate, formatClock, formatNumber } from '../api';

interface StreamTelemetryChartProps {
  state: Snapshot;
}

type MetricKey = 'throughput' | 'pps' | 'drop_pps' | 'latency_us' | 'cps' | 'active_flows';
type ChartLayout = 'lines' | 'stacked';
type Direction = 'rx' | 'tx';

interface SeriesMeta {
  key: string;
  name: string;
  pgId: number | null;
  port: number | null;
  color: string;
}

const STREAM_PALETTE = [
  '#22d3ee', // cyan
  '#a78bfa', // violet
  '#34d399', // emerald
  '#f59e0b', // amber
  '#fb7185', // rose
  '#38bdf8', // sky
  '#a3e635', // lime
  '#fb923c', // orange
];

const CHART_W = 840;
const CHART_H = 264;
const PAD_LEFT = 66;
const PAD_RIGHT = 18;
const PAD_TOP = 24;
const PAD_BOTTOM = 28;
const PLOT_W = CHART_W - PAD_LEFT - PAD_RIGHT;
const PLOT_H = CHART_H - PAD_TOP - PAD_BOTTOM;

function metricOptions(mode: Mode): Array<{ key: MetricKey; label: string; stackable: boolean }> {
  if (mode === 'ASTF') {
    return [
      { key: 'throughput', label: 'L7 Throughput', stackable: true },
      { key: 'cps', label: 'Sessions / s', stackable: true },
      { key: 'active_flows', label: 'Holding flows', stackable: true },
      { key: 'pps', label: 'PPS', stackable: true },
    ];
  }
  return [
    { key: 'throughput', label: 'L1 Throughput', stackable: true },
    { key: 'pps', label: 'PPS', stackable: true },
    { key: 'drop_pps', label: 'Drop rate', stackable: true },
    { key: 'latency_us', label: 'Latency (us)', stackable: false },
  ];
}

function readMetricValue(
  sample: StreamSample | undefined,
  metric: MetricKey,
  direction: Direction,
): number | null {
  if (!sample) return null;
  switch (metric) {
    case 'throughput':
      return direction === 'tx' ? sample.tx_bps : sample.rx_bps;
    case 'pps':
      return direction === 'tx' ? sample.tx_pps : sample.rx_pps;
    case 'drop_pps':
      return sample.drop_pps;
    case 'latency_us':
      return sample.latency_us ?? null;
    case 'cps':
      return sample.cps ?? null;
    case 'active_flows':
      return sample.active_flows ?? null;
  }
}

function formatMetricTick(val: number, metric: MetricKey): string {
  if (val === 0) return '0';
  if (metric === 'throughput') {
    if (val >= 1e9) return `${(val / 1e9).toFixed(val >= 10e9 ? 0 : 1)}G`;
    if (val >= 1e6) return `${(val / 1e6).toFixed(val >= 100e6 ? 0 : 1)}M`;
    if (val >= 1e3) return `${(val / 1e3).toFixed(0)}K`;
    return `${val.toFixed(0)}`;
  }
  if (metric === 'latency_us') {
    if (val >= 1000) return `${(val / 1000).toFixed(1)}ms`;
    return `${val.toFixed(val < 10 ? 1 : 0)}`;
  }
  if (val >= 1e6) return `${(val / 1e6).toFixed(1)}M`;
  if (val >= 1e3) return `${(val / 1e3).toFixed(val >= 10e3 ? 0 : 1)}k`;
  return val < 10 ? val.toFixed(1) : val.toFixed(0);
}

function formatMetricValue(val: number | null, metric: MetricKey): string {
  if (val == null || Number.isNaN(val)) return '—';
  switch (metric) {
    case 'throughput':
      return formatBitrate(val);
    case 'pps':
    case 'drop_pps':
      return `${formatNumber(val, 1, val < 10 ? 1 : 0)} pps`;
    case 'latency_us':
      return val >= 1000 ? `${(val / 1000).toFixed(2)} ms` : `${formatNumber(val, 1, 1)} µs`;
    case 'cps':
      return `${formatNumber(val, 1, 1)} CPS`;
    case 'active_flows':
      return `${formatNumber(val, 1, 0)} flows`;
  }
}

function unitCaption(metric: MetricKey, mode: Mode, direction: Direction): string {
  if (metric === 'throughput') {
    const layer = mode === 'ASTF' ? 'L7' : 'L1';
    return `${direction.toUpperCase()} ${layer} bps`;
  }
  if (metric === 'pps') return `${direction.toUpperCase()} pps`;
  if (metric === 'drop_pps') return 'Drop pps';
  if (metric === 'latency_us') return 'Avg µs';
  if (metric === 'cps') return 'Conn / s';
  return 'Active';
}

export default function StreamTelemetryChart({ state }: StreamTelemetryChartProps) {
  const uid = useId().replace(/:/g, '');
  const [metric, setMetric] = useState<MetricKey>('throughput');
  const [layout, setLayout] = useState<ChartLayout>('lines');
  const [direction, setDirection] = useState<Direction>(state.mode === 'ASTF' ? 'rx' : 'tx');
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [paused, setPaused] = useState(false);
  const [frozenPoints, setFrozenPoints] = useState<HistoryPoint[] | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const options = useMemo(() => metricOptions(state.mode), [state.mode]);

  // Keep metric & default direction aligned when switching between STL and ASTF
  useEffect(() => {
    if (!options.some((o) => o.key === metric)) {
      setMetric('throughput');
    }
    setDirection(state.mode === 'ASTF' ? 'rx' : 'tx');
  }, [state.mode, options, metric]);

  const activeMetricOpt = options.find((o) => o.key === metric) ?? options[0];
  const effectiveLayout: ChartLayout = activeMetricOpt.stackable ? layout : 'lines';
  const showDirection = metric === 'throughput' || metric === 'pps';

  const points = paused && frozenPoints ? frozenPoints : state.history;

  // Discover active series from current stream_stats first, falling back to recent history keys
  const series = useMemo<SeriesMeta[]>(() => {
    const map = new Map<string, Omit<SeriesMeta, 'color'>>();
    for (const st of state.stream_stats ?? []) {
      const key = String(st.id ?? '');
      if (!key) continue;
      map.set(key, {
        key,
        name: st.name ?? `Stream ${key}`,
        pgId: st.pg_id ?? null,
        port: st.port ?? null,
      });
    }
    if (map.size === 0) {
      for (let i = points.length - 1; i >= 0; i -= 1) {
        const streams = points[i]?.streams;
        if (!streams) continue;
        for (const [key, sample] of Object.entries(streams)) {
          if (!map.has(key)) {
            map.set(key, {
              key,
              name: sample.name || `Stream ${key}`,
              pgId: sample.pg_id ?? null,
              port: sample.port ?? null,
            });
          }
        }
        if (map.size > 0) break;
      }
    }
    return Array.from(map.values())
      .sort((a, b) => Number(a.key) - Number(b.key))
      .map((item, idx) => ({
        ...item,
        color: STREAM_PALETTE[idx % STREAM_PALETTE.length],
      }));
  }, [state.stream_stats, points]);

  const visibleSeries = useMemo(
    () => series.filter((s) => !hidden.has(s.key)),
    [series, hidden],
  );

  // Points that actually contain at least one stream telemetry sample
  const streamPoints = useMemo(
    () => points.filter((p) => p.streams && Object.keys(p.streams).length > 0),
    [points],
  );

  const togglePause = () => {
    if (!paused) {
      setFrozenPoints(state.history.slice());
      setPaused(true);
    } else {
      setFrozenPoints(null);
      setPaused(false);
    }
  };

  const toggleSeries = (key: string) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else if (series.length - next.size > 1) {
        next.add(key);
      }
      return next;
    });
  };

  const soloSeries = (key: string) => {
    setHidden((prev) => {
      const allOthersHidden =
        series.length > 1 && series.every((s) => s.key === key || prev.has(s.key));
      if (allOthersHidden) return new Set();
      return new Set(series.filter((s) => s.key !== key).map((s) => s.key));
    });
  };

  const maxVal = useMemo(() => {
    if (streamPoints.length === 0 || visibleSeries.length === 0) return 1;
    let peak = 0;
    if (effectiveLayout === 'stacked') {
      for (const pt of streamPoints) {
        let sum = 0;
        for (const s of visibleSeries) {
          const v = readMetricValue(pt.streams?.[s.key], metric, direction);
          if (v != null && v > 0) sum += v;
        }
        if (sum > peak) peak = sum;
      }
    } else {
      for (const pt of streamPoints) {
        for (const s of visibleSeries) {
          const v = readMetricValue(pt.streams?.[s.key], metric, direction);
          if (v != null && v > peak) peak = v;
        }
      }
    }
    const floor = metric === 'throughput' ? 1e4 : metric === 'latency_us' ? 10 : 1;
    return Math.max(floor, peak * 1.16);
  }, [streamPoints, visibleSeries, effectiveLayout, metric, direction]);

  const xFor = (idx: number) =>
    PAD_LEFT + (streamPoints.length <= 1 ? 0 : (idx / (streamPoints.length - 1)) * PLOT_W);
  const yFor = (val: number) =>
    PAD_TOP + PLOT_H - (Math.max(0, Math.min(maxVal, val)) / maxVal) * PLOT_H;

  const handlePointerMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (streamPoints.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * CHART_W;
    const clamped = Math.max(PAD_LEFT, Math.min(PAD_LEFT + PLOT_W, relX));
    const idx = Math.round(((clamped - PAD_LEFT) / PLOT_W) * (streamPoints.length - 1));
    setHoverIdx(Math.max(0, Math.min(streamPoints.length - 1, idx)));
  };

  const latestPoint = streamPoints.at(-1);
  const activePoint = hoverIdx !== null && streamPoints[hoverIdx] ? streamPoints[hoverIdx] : null;
  const displayPoint = activePoint ?? latestPoint ?? null;

  const timeTicks =
    streamPoints.length >= 2
      ? [0, Math.floor((streamPoints.length - 1) / 2), streamPoints.length - 1]
      : [];

  // Precompute stacked cumulative bands when in stacked mode
  const stackedBands = useMemo(() => {
    if (effectiveLayout !== 'stacked' || streamPoints.length < 2) return [];
    const baseline = new Array<number>(streamPoints.length).fill(0);
    return visibleSeries.map((s) => {
      const lower = baseline.slice();
      const upper = streamPoints.map((pt, idx) => {
        const v = Math.max(0, readMetricValue(pt.streams?.[s.key], metric, direction) ?? 0);
        const top = lower[idx] + v;
        baseline[idx] = top;
        return top;
      });
      const topPts = upper.map((v, idx) => `${xFor(idx).toFixed(1)},${yFor(v).toFixed(1)}`);
      const botPts = lower
        .map((v, idx) => `${xFor(idx).toFixed(1)},${yFor(v).toFixed(1)}`)
        .reverse();
      return {
        series: s,
        upper,
        polygon: [...topPts, ...botPts].join(' '),
        topLine: topPts.join(' '),
      };
    });
  }, [effectiveLayout, streamPoints, visibleSeries, metric, direction, maxVal]);

  const readoutTotal = useMemo(() => {
    if (!displayPoint || !activeMetricOpt.stackable) return null;
    let sum = 0;
    let any = false;
    for (const s of visibleSeries) {
      const v = readMetricValue(displayPoint.streams?.[s.key], metric, direction);
      if (v != null) {
        sum += v;
        any = true;
      }
    }
    return any ? sum : null;
  }, [displayPoint, activeMetricOpt.stackable, visibleSeries, metric, direction]);

  return (
    <section className="panel stream-chart-panel" aria-label="Per-stream flow telemetry">
      <div className="section-head">
        <div className="section-title">
          <span className="eyebrow">
            04A · PER-STREAM FLOW TELEMETRY /{' '}
            {state.driver === 'demo' ? 'SYNTHETIC DEMO' : 'LIVE TRex SDK'}
          </span>
          <h2>
            Per-Stream Flow Telemetry{' '}
            <small className="mono-dim">
              ({series.length} {state.mode === 'STL' ? 'streams' : 'templates'})
            </small>
          </h2>
        </div>

        <div className="chart-toolbar">
          <div className="segmented chart-mode-seg" role="group" aria-label="Stream telemetry metric">
            {options.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={metric === opt.key ? 'active' : ''}
                aria-pressed={metric === opt.key}
                onClick={() => setMetric(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {showDirection && (
            <div className="segmented chart-mode-seg" role="group" aria-label="Flow direction">
              <button
                type="button"
                className={direction === 'tx' ? 'active' : ''}
                aria-pressed={direction === 'tx'}
                onClick={() => setDirection('tx')}
              >
                Tx
              </button>
              <button
                type="button"
                className={direction === 'rx' ? 'active' : ''}
                aria-pressed={direction === 'rx'}
                onClick={() => setDirection('rx')}
              >
                Rx
              </button>
            </div>
          )}

          <div className="segmented chart-mode-seg" role="group" aria-label="Stream chart layout">
            <button
              type="button"
              className={effectiveLayout === 'lines' ? 'active' : ''}
              aria-pressed={effectiveLayout === 'lines'}
              onClick={() => setLayout('lines')}
              title="Individual per-stream lines"
            >
              Lines
            </button>
            <button
              type="button"
              className={effectiveLayout === 'stacked' ? 'active' : ''}
              aria-pressed={effectiveLayout === 'stacked'}
              disabled={!activeMetricOpt.stackable}
              onClick={() => setLayout('stacked')}
              title={
                activeMetricOpt.stackable
                  ? 'Stacked area showing each stream contribution to aggregate load'
                  : 'Latency cannot be stacked'
              }
            >
              Stacked
            </button>
          </div>

          {streamPoints.length >= 2 && (
            <button
              type="button"
              className={`button tiny ${paused ? 'primary' : 'ghost'}`}
              aria-pressed={paused}
              onClick={togglePause}
            >
              {paused ? <Play size={12} aria-hidden="true" /> : <Pause size={12} aria-hidden="true" />}
              <span>{paused ? 'Resume' : 'Pause'}</span>
            </button>
          )}
        </div>
      </div>

      {series.length > 0 && (
        <div className="stream-legend-bar" role="group" aria-label="Toggle per-stream series">
          {series.map((s) => {
            const isHidden = hidden.has(s.key);
            const curVal = readMetricValue(displayPoint?.streams?.[s.key], metric, direction);
            return (
              <button
                key={s.key}
                type="button"
                className={`stream-legend-pill ${isHidden ? 'off' : ''}`}
                aria-pressed={!isHidden}
                title="Click to toggle · double-click to solo this stream"
                onClick={() => toggleSeries(s.key)}
                onDoubleClick={() => soloSeries(s.key)}
              >
                <span
                  className="stream-swatch"
                  style={{ backgroundColor: s.color }}
                  aria-hidden="true"
                />
                <span className="mono stream-legend-id">
                  {state.mode === 'STL' && s.pgId != null ? `PG ${s.pgId}` : `T${s.key}`}
                </span>
                <span className="stream-legend-name">{s.name}</span>
                <strong className="mono stream-legend-val">
                  {formatMetricValue(curVal, metric)}
                </strong>
              </button>
            );
          })}
          {hidden.size > 0 && (
            <button
              type="button"
              className="button tiny ghost"
              onClick={() => setHidden(new Set())}
            >
              Show all
            </button>
          )}
        </div>
      )}

      <div className="hist-body">
        {streamPoints.length < 2 || series.length === 0 ? (
          <div className="chart-empty hist-empty">
            <Activity size={24} aria-hidden="true" />
            <strong>Awaiting per-stream telemetry samples</strong>
            <p>
              Compile one or more {state.mode === 'STL' ? 'streams' : 'templates'} and start a run
              to track individual flow curves in real time.
            </p>
          </div>
        ) : (
          <div className="hist-canvas-wrap">
            <div className="hist-readout mono" aria-live="polite">
              <span className="hist-readout-range">
                {activePoint ? formatClock(activePoint.time) : 'Live'}
              </span>
              {readoutTotal != null && (
                <span>
                  Total <strong>{formatMetricValue(readoutTotal, metric)}</strong>
                </span>
              )}
              {visibleSeries.slice(0, 5).map((s) => {
                const v = readMetricValue(displayPoint?.streams?.[s.key], metric, direction);
                return (
                  <span key={s.key} className="stream-readout-item">
                    <span
                      className="stream-swatch-sm"
                      style={{ backgroundColor: s.color }}
                      aria-hidden="true"
                    />
                    {s.name}: <strong>{formatMetricValue(v, metric)}</strong>
                  </span>
                );
              })}
              {visibleSeries.length > 5 && (
                <span className="text-muted">+{visibleSeries.length - 5} more</span>
              )}
            </div>

            <svg
              className="hist-svg stream-flow-svg"
              viewBox={`0 0 ${CHART_W} ${CHART_H}`}
              role="img"
              aria-label={`Per-stream ${activeMetricOpt.label} chart (${effectiveLayout}) across ${visibleSeries.length} streams`}
              onMouseMove={handlePointerMove}
              onMouseLeave={() => setHoverIdx(null)}
            >
              <defs>
                {series.map((s) => (
                  <linearGradient
                    key={s.key}
                    id={`sf-fill-${uid}-${s.key}`}
                    x1="0"
                    x2="0"
                    y1="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor={s.color} stopOpacity="0.32" />
                    <stop offset="100%" stopColor={s.color} stopOpacity="0.04" />
                  </linearGradient>
                ))}
              </defs>

              {[0, 1, 2, 3].map((tick) => {
                const val = (maxVal * tick) / 3;
                const y = PAD_TOP + PLOT_H - (tick / 3) * PLOT_H;
                return (
                  <g key={tick}>
                    <line
                      x1={PAD_LEFT}
                      x2={CHART_W - PAD_RIGHT}
                      y1={y}
                      y2={y}
                      stroke="var(--line)"
                      strokeDasharray={tick === 0 ? undefined : '3 4'}
                    />
                    <text x={PAD_LEFT - 8} y={y + 4} textAnchor="end" className="axis">
                      {formatMetricTick(val, metric)}
                    </text>
                  </g>
                );
              })}

              <text x={8} y={13} textAnchor="start" className="axis">
                {unitCaption(metric, state.mode, direction)}
              </text>

              {effectiveLayout === 'stacked'
                ? stackedBands.map((band) => (
                    <g key={band.series.key}>
                      <polygon
                        points={band.polygon}
                        fill={`url(#sf-fill-${uid}-${band.series.key})`}
                      />
                      <polyline
                        points={band.topLine}
                        fill="none"
                        stroke={band.series.color}
                        strokeWidth="2"
                        strokeLinejoin="round"
                      />
                    </g>
                  ))
                : visibleSeries.map((s) => {
                    const segs: string[][] = [];
                    let cur: string[] = [];
                    streamPoints.forEach((pt, idx) => {
                      const v = readMetricValue(pt.streams?.[s.key], metric, direction);
                      if (v == null) {
                        if (cur.length > 0) {
                          segs.push(cur);
                          cur = [];
                        }
                      } else {
                        cur.push(`${xFor(idx).toFixed(1)},${yFor(v).toFixed(1)}`);
                      }
                    });
                    if (cur.length > 0) segs.push(cur);
                    return (
                      <g key={s.key}>
                        {segs.map((pts, segIdx) =>
                          pts.length >= 2 ? (
                            <polyline
                              key={segIdx}
                              points={pts.join(' ')}
                              fill="none"
                              stroke={s.color}
                              strokeWidth="2.2"
                              strokeLinejoin="round"
                              strokeLinecap="round"
                            />
                          ) : null,
                        )}
                      </g>
                    );
                  })}

              {activePoint && hoverIdx !== null && (
                <g pointerEvents="none">
                  <line
                    x1={xFor(hoverIdx)}
                    x2={xFor(hoverIdx)}
                    y1={PAD_TOP}
                    y2={PAD_TOP + PLOT_H}
                    stroke="var(--muted)"
                    strokeWidth="1"
                    strokeDasharray="2 2"
                  />
                  {effectiveLayout === 'stacked'
                    ? stackedBands.map((band) => (
                        <circle
                          key={band.series.key}
                          cx={xFor(hoverIdx)}
                          cy={yFor(band.upper[hoverIdx] ?? 0)}
                          r="3.8"
                          fill={band.series.color}
                          stroke="var(--panel)"
                          strokeWidth="1.3"
                        />
                      ))
                    : visibleSeries.map((s) => {
                        const v = readMetricValue(activePoint.streams?.[s.key], metric, direction);
                        if (v == null) return null;
                        return (
                          <circle
                            key={s.key}
                            cx={xFor(hoverIdx)}
                            cy={yFor(v)}
                            r="3.8"
                            fill={s.color}
                            stroke="var(--panel)"
                            strokeWidth="1.3"
                          />
                        );
                      })}
                </g>
              )}

              {timeTicks.map((idx, pos) => (
                <text
                  key={pos}
                  x={xFor(idx)}
                  y={CHART_H - 7}
                  textAnchor={pos === 0 ? 'start' : pos === 2 ? 'end' : 'middle'}
                  className="axis"
                >
                  {formatClock(streamPoints[idx].time)}
                </text>
              ))}
            </svg>
          </div>
        )}
      </div>

      <div className="section-foot">
        <span>
          Click any stream pill to hide/show · double-click to solo · {streamPoints.length} samples
          {paused ? ' · paused' : ''}
        </span>
        <span className="mono">
          {state.mode === 'ASTF'
            ? 'Per-template client-side L7 counters'
            : 'Per-PG tagged stream telemetry'}
        </span>
      </div>
    </section>
  );
}
