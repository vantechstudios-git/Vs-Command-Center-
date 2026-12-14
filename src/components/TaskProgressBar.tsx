import React from 'react';
import {Loader2, X} from 'lucide-react';
import type {TransferProgress} from '../shared/types';

function formatEtaSeconds(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  const h = Math.floor(m / 60);
  if (h > 0) {
    return `${h}:${String(m % 60).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

interface TaskProgressBarProps {
  progress?: TransferProgress | null;
  label?: string;
  pct?: number;
  indeterminate?: boolean;
  onCancel?: () => void;
  compact?: boolean;
  className?: string;
}

export function TaskProgressBar({
  progress,
  label,
  pct,
  indeterminate = false,
  onCancel,
  compact = false,
  className = '',
}: TaskProgressBarProps) {
  const displayLabel = progress?.label || label || 'Verarbeite…';
  const rawPct = progress ? progress.pct : (pct ?? 0);
  const clampedPct = Math.max(0, Math.min(100, Math.round(rawPct)));
  const isIndeterminate = indeterminate || (progress == null && pct === undefined);

  const metaParts: string[] = [];
  if (progress?.fps && progress.fps > 0) metaParts.push(`${progress.fps} fps`);
  if (progress?.speed) metaParts.push(progress.speed);
  if (progress?.etaSec !== undefined && progress.etaSec >= 0 && progress.phase === 'processing') {
    metaParts.push(`Noch ca. ${formatEtaSeconds(progress.etaSec)}`);
  }

  return (
    <div
      className={`rounded-lg border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900/70 ${
        compact ? 'px-3 py-2' : 'px-4 py-3'
      } ${className}`}
    >
      <div className="flex items-center justify-between gap-3 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-zinc-700 dark:text-zinc-300" />
          <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
            {displayLabel}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {metaParts.length > 0 && (
            <span className="hidden font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400 sm:inline">
              {metaParts.join(' · ')}
            </span>
          )}
          {!isIndeterminate && (
            <span className="font-mono text-xs font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
              {clampedPct}%
            </span>
          )}
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              title="Vorgang abbrechen"
              className="inline-flex items-center gap-1 rounded border border-zinc-300 px-2 py-0.5 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-200 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <X className="h-3 w-3" />
              Abbrechen
            </button>
          )}
        </div>
      </div>

      {metaParts.length > 0 && (
        <div className="mt-1 font-mono text-[10px] tabular-nums text-zinc-500 dark:text-zinc-400 sm:hidden">
          {metaParts.join(' · ')}
        </div>
      )}

      <div
        className={`relative w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800 ${
          compact ? 'mt-1.5 h-1.5' : 'mt-2 h-2'
        }`}
      >
        {isIndeterminate ? (
          <div className="h-full w-2/5 animate-pulse rounded-full bg-zinc-900 dark:bg-white" />
        ) : (
          <div
            className="h-full bg-zinc-950 transition-all duration-200 dark:bg-white"
            style={{width: `${Math.max(2, clampedPct)}%`}}
          />
        )}
      </div>
    </div>
  );
}
