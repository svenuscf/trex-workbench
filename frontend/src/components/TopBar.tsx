import {
  ChevronRight,
  LockKeyhole,
  Menu,
  Moon,
  PlugZap,
  ShieldCheck,
  Sparkles,
  Sun,
} from 'lucide-react';
import type { Driver, Mode, Section, Snapshot, Theme } from '../types';

interface TopBarProps {
  section: Section;
  mode: Mode;
  driver: Driver;
  state: Snapshot;
  theme: Theme;
  frozen: boolean;
  busy: string;
  onDriverChange: (driver: Driver) => void;
  onConnect: () => void;
  onToggleTheme: () => void;
  onOpenMobileMenu: () => void;
}

const SECTION_LABELS: Record<Section, string> = {
  workspace: 'Traffic workspace',
  control: 'Control plane (ARP · Groups · BGP)',
  results: 'Live results',
  events: 'Run log',
  system: 'System & access',
};

export default function TopBar({
  section,
  mode,
  driver,
  state,
  theme,
  frozen,
  busy,
  onDriverChange,
  onConnect,
  onToggleTheme,
  onOpenMobileMenu,
}: TopBarProps) {
  const isDemo = state.driver === 'demo';
  const isLiveWritable = !isDemo && state.live_enabled;

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-button mobile-menu-btn"
          aria-label="Open navigation menu"
          onClick={onOpenMobileMenu}
        >
          <Menu size={17} />
        </button>

        <div className="breadcrumb">
          <span className="crumb-root">{mode}</span>
          <ChevronRight size={13} aria-hidden="true" />
          <strong>{SECTION_LABELS[section]}</strong>
        </div>

        <div
          className={`source-chip ${isDemo ? 'demo' : isLiveWritable ? 'live' : 'readonly'}`}
          title={
            isDemo
              ? 'Synthetic demo mode — all counters are simulated and no packets leave the host.'
              : isLiveWritable
                ? 'Live TRex SDK with write controls enabled — only acquired lab ports transmit.'
                : 'Live TRex SDK read-only — live writes are locked on the backend.'
          }
        >
          {isDemo ? (
            <Sparkles size={13} aria-hidden="true" />
          ) : isLiveWritable ? (
            <ShieldCheck size={13} aria-hidden="true" />
          ) : (
            <LockKeyhole size={13} aria-hidden="true" />
          )}
          <strong>{isDemo ? 'SYNTHETIC DEMO' : isLiveWritable ? 'LIVE ENGINE' : 'LIVE READ-ONLY'}</strong>
          <span className="source-chip-detail">
            {isDemo
              ? 'No packets leave host'
              : isLiveWritable
                ? 'Acquired lab ports only'
                : 'Writes locked'}
          </span>
        </div>
      </div>

      <div className="topbar-right">
        <div className="conn-status" aria-live="polite">
          <span className={`status-dot ${state.connected ? 'on' : ''}`} aria-hidden="true" />
          <span>{state.connected ? 'Connected' : 'Disconnected'}</span>
        </div>

        <select
          className="select-compact"
          aria-label="Engine source"
          value={driver}
          disabled={frozen}
          onChange={(e) => onDriverChange(e.target.value as Driver)}
        >
          <option value="demo">Demo engine</option>
          <option value="live">Live TRex SDK</option>
        </select>

        <button
          type="button"
          className={`button small ${state.connected ? '' : 'primary'}`}
          disabled={frozen}
          onClick={onConnect}
        >
          <PlugZap size={14} aria-hidden="true" />
          <span>{busy === 'connect' ? 'Connecting…' : state.connected ? 'Reconnect' : 'Connect'}</span>
        </button>

        <button
          type="button"
          className="button small theme-toggle"
          aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          onClick={onToggleTheme}
        >
          {theme === 'dark' ? (
            <Sun size={14} aria-hidden="true" />
          ) : (
            <Moon size={14} aria-hidden="true" />
          )}
          <span className="theme-toggle-label">{theme === 'dark' ? 'Light' : 'Dark'}</span>
        </button>
      </div>
    </header>
  );
}
