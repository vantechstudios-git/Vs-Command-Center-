import React, {useEffect, useState} from 'react';
import {Cpu} from 'lucide-react';
import {commandAdapter} from '../core/runtimeAdapter';
import type {GpuAccelerationInfo, GpuPreference} from '../shared/types';

let sharedGpuPromise: Promise<GpuAccelerationInfo | null> | null = null;

function loadGpuInfo(): Promise<GpuAccelerationInfo | null> {
  if (!sharedGpuPromise) {
    sharedGpuPromise = commandAdapter
      .getCapabilities()
      .then((cap) => cap.gpu || null)
      .catch(() => null);
  }
  return sharedGpuPromise;
}

interface GpuEncoderSelectProps {
  value: GpuPreference;
  onChange: (next: GpuPreference) => void;
  compact?: boolean;
}

export function GpuEncoderSelect({value, onChange, compact = false}: GpuEncoderSelectProps) {
  const [gpu, setGpu] = useState<GpuAccelerationInfo | null>(null);

  useEffect(() => {
    let active = true;
    void loadGpuInfo().then((info) => {
      if (active) setGpu(info);
    });
    return () => {
      active = false;
    };
  }, []);

  const detectedSummary = !gpu
    ? 'Prüfe GPU…'
    : gpu.available
      ? `Aktiv: ${gpu.activeLabel}`
      : 'Kein GPU-Encoder erkannt (CPU aktiv)';

  return (
    <div className={compact ? 'space-y-1' : 'space-y-1.5'}>
      <div className="flex items-center justify-between gap-2">
        <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-700 dark:text-zinc-300">
          <Cpu className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400" />
          <span>GPU-Beschleunigung</span>
        </label>
        <span className="truncate font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
          {detectedSummary}
        </span>
      </div>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as GpuPreference)}
        className="w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 focus:border-zinc-900 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-white"
      >
        <option value="auto">
          Auto ({gpu?.available ? gpu.activeLabel : 'GPU wenn verfügbar, sonst CPU'})
        </option>
        <option value="nvenc">
          NVIDIA NVENC {gpu ? (gpu.nvidia.available ? '· Erkannt' : '· Fallback CPU') : ''}
        </option>
        <option value="amf">
          AMD AMF {gpu ? (gpu.amd.available ? '· Erkannt' : '· Fallback CPU') : ''}
        </option>
        <option value="qsv">
          Intel QuickSync {gpu ? (gpu.intel.available ? '· Erkannt' : '· Fallback CPU') : ''}
        </option>
        <option value="videotoolbox">
          Apple VideoToolbox {gpu ? (gpu.apple.available ? '· Erkannt' : '· Fallback CPU') : ''}
        </option>
        <option value="cpu">CPU (Software x264 / x265)</option>
      </select>
    </div>
  );
}
