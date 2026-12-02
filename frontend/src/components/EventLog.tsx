import { useState } from 'react';
import { Download } from 'lucide-react';
import type { EventItem } from '../types';
import { formatClock } from '../api';

interface EventLogProps {
  events: EventItem[];
  connected: boolean;
  busy: string;
  compact?: boolean;
  onExportReport: () => void;
}

type FilterLevel = 'all' | 'run' | 'alert';

export default function EventLog({
  events,
  connected,
  busy,
  compact = false,
  onExportReport,
}: EventLogProps) {
  const [filter, setFilter] = useState<FilterLevel>('all');

  const filtered = events.filter((e) => {
    if (filter === 'all') return true;
    if (filter === 'run') return e.level === 'run' || e.level === 'success';
    return e.level === 'error' || e.level === 'warning';
  });

  const shown = compact ? filtered.slice(0, 6) : filtered.slice(0, 80);

  return (
    <section className="panel event-panel" aria-label="Session activity journal">
      <div className="section-head">
        <div className="section-title">
          <span className="eyebrow">SESSION JOURNAL</span>
          <h3>
            Activity
            <span className="badge-count">{events.length}</span>
          </h3>
        </div>

        <div className="button-group">
          {!compact && (
            <div className="segmented" role="group" aria-label="Filter log entries">
              <button
                type="button"
                className={filter === 'all' ? 'active' : ''}
                onClick={() => setFilter('all')}
              >
                All
              </button>
              <button
                type="button"
                className={filter === 'run' ? 'active' : ''}
                onClick={() => setFilter('run')}
              >
                Runs
              </button>
              <button
                type="button"
                className={filter === 'alert' ? 'active' : ''}
                onClick={() => setFilter('alert')}
              >
                Warn/Err
              </button>
            </div>
          )}

          <button
            type="button"
            className="button small ghost"
            disabled={!connected || Boolean(busy)}
            onClick={onExportReport}
          >
            <Download size={14} aria-hidden="true" />
            <span>{busy === 'export' ? 'Exporting…' : 'Export JSON report'}</span>
          </button>
        </div>
      </div>

      {shown.length > 0 ? (
        <div className="event-list">
          {shown.map((e) => (
            <div className={`event-row level-${e.level}`} key={e.id}>
              <span className="event-time mono">{formatClock(e.time)}</span>
              <span className={`event-dot level-${e.level}`} aria-hidden="true" />
              <span className="event-text">{e.text}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty-inline">
          {events.length === 0
            ? 'Connection, port ownership, compile, protocol, and run actions are recorded here.'
            : 'No log entries match this filter.'}
        </div>
      )}
    </section>
  );
}
