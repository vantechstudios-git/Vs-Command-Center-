import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Download,
  Search,
  Clipboard,
  Music,
  Film,
  Loader2,
  AlertCircle,
  ExternalLink,
  ListVideo,
  CheckSquare,
  Square,
  X,
  ChevronDown,
  ChevronUp,
  Trash2,
  CheckCircle2,
  Clock,
  RotateCcw,
} from 'lucide-react';
import {TaskProgressBar} from '../components/TaskProgressBar';
import {commandAdapter} from '../core/runtimeAdapter';
import type {
  YoutubeJobStatus,
  YoutubePlaylistInfo,
  YoutubeVideoInfo,
} from '../shared/types';
import {formatBytes, formatDuration, triggerBlobDownload} from '../utils/formatters';

type LookupMode = 'auto' | 'video' | 'playlist';

type BatchPresetId = 'best_1080' | 'best_2160' | '720p' | '480p' | 'mp3';

interface DownloadQueueItem {
  localId: string;
  url: string;
  title: string;
  thumbnailUrl?: string;
  mode: 'video' | 'mp3';
  itag?: number;
  mux?: boolean;
  maxHeight?: number;
  qualityText: string;
  serverJobId?: string;
  status: YoutubeJobStatus;
  phaseLabel: string;
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBps: number;
  engine?: string;
  filename?: string;
  error?: string;
  savedBlob?: {blob: Blob; filename: string};
}

const BATCH_PRESETS: Array<{
  id: BatchPresetId;
  label: string;
  mode: 'video' | 'mp3';
  maxHeight?: number;
}> = [
  {id: 'best_1080', label: 'Video + Audio (bis 1080p MP4)', mode: 'video', maxHeight: 1080},
  {id: 'best_2160', label: 'Video + Audio (Max bis 4K MP4)', mode: 'video', maxHeight: 2160},
  {id: '720p', label: 'Video + Audio (720p MP4)', mode: 'video', maxHeight: 720},
  {id: '480p', label: 'Video + Audio (480p MP4)', mode: 'video', maxHeight: 480},
  {id: 'mp3', label: 'Nur Audio (MP3 320 kbps)', mode: 'mp3'},
];

const MAX_CONCURRENT_DOWNLOADS = 1;

function isLikelyPlaylistUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    const list = u.searchParams.get('list');
    const v = u.searchParams.get('v');
    if (u.pathname.includes('/playlist') && Boolean(list)) return true;
    return Boolean(list) && !v && u.hostname !== 'youtu.be';
  } catch {
    return false;
  }
}

function hasAnyListParam(raw: string): boolean {
  try {
    const u = new URL(raw);
    return Boolean(u.searchParams.get('list'));
  } catch {
    return false;
  }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, {once: true});
  });
}

export function YoutubeDownloaderTab() {
  const [url, setUrl] = useState('');
  const [lookupMode, setLookupMode] = useState<LookupMode>('auto');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<YoutubeVideoInfo | null>(null);
  const [playlistInfo, setPlaylistInfo] = useState<YoutubePlaylistInfo | null>(null);
  const [selectedVideoIds, setSelectedVideoIds] = useState<Set<string>>(new Set());
  const [batchPreset, setBatchPreset] = useState<BatchPresetId>('best_1080');
  const [thumbFailed, setThumbFailed] = useState(false);

  // Download Queue & Progress Bars Menu
  const [queue, setQueue] = useState<DownloadQueueItem[]>([]);
  const [queueMenuOpen, setQueueMenuOpen] = useState(true);

  const runningIdsRef = useRef<Set<string>>(new Set());
  const abortMapRef = useRef<Map<string, AbortController>>(new Map());

  useEffect(() => {
    const abortMap = abortMapRef.current;
    return () => {
      for (const ac of abortMap.values()) {
        ac.abort();
      }
      abortMap.clear();
    };
  }, []);

  const updateQueueItem = useCallback(
    (localId: string, patch: Partial<DownloadQueueItem>) => {
      setQueue((prev) =>
        prev.map((item) => (item.localId === localId ? {...item, ...patch} : item)),
      );
    },
    [],
  );

  const processQueueItem = useCallback(
    async (item: DownloadQueueItem) => {
      const ac = new AbortController();
      abortMapRef.current.set(item.localId, ac);
      let serverJobId: string | undefined;

      try {
        updateQueueItem(item.localId, {
          status: 'downloading',
          phaseLabel: 'Initialisiere Download-Job…',
          progressPct: 2,
          error: undefined,
        });

        const started = await commandAdapter.startYoutubeJob({
          url: item.url,
          mode: item.mode,
          itag: item.itag,
          mux: item.mux,
          maxHeight: item.maxHeight,
        });

        if (ac.signal.aborted) {
          void commandAdapter.cancelYoutubeJob(started.jobId);
          return;
        }

        serverJobId = started.jobId;
        updateQueueItem(item.localId, {
          serverJobId,
          status: started.status,
          phaseLabel: started.phaseLabel,
          progressPct: started.progressPct,
        });

        let prevBytes = 0;
        let prevTime = Date.now();
        let smoothedSpeed = 0;
        let lastProgressAt = Date.now();
        let ready = false;

        while (!ac.signal.aborted) {
          await abortableSleep(400, ac.signal);
          if (ac.signal.aborted) break;

          const st = await commandAdapter.getYoutubeJobStatus(serverJobId);
          const now = Date.now();
          const dt = Math.max(0.25, (now - prevTime) / 1000);
          const delta = Math.max(0, st.downloadedBytes - prevBytes);
          if (st.status === 'downloading') {
            if (delta > 0) {
              lastProgressAt = now;
              const instant = delta / dt;
              smoothedSpeed = smoothedSpeed > 0 ? smoothedSpeed * 0.55 + instant * 0.45 : instant;
            } else if (now - lastProgressAt > 2500) {
              smoothedSpeed = 0;
            }
          } else {
            smoothedSpeed = 0;
          }
          const speedBps =
            st.status === 'downloading'
              ? (st.speedBps && st.speedBps > 0 ? st.speedBps : smoothedSpeed)
              : 0;
          prevBytes = st.downloadedBytes;
          prevTime = now;

          updateQueueItem(item.localId, {
            status: st.status,
            phaseLabel: st.phaseLabel,
            progressPct: st.progressPct,
            downloadedBytes: st.downloadedBytes,
            totalBytes: st.totalBytes,
            speedBps,
            engine: st.engine,
            filename: st.filename,
            error: st.error,
          });

          if (st.status === 'ready') {
            ready = true;
            break;
          }
          if (st.status === 'error' || st.status === 'cancelled') {
            return;
          }
        }

        if (!ready || ac.signal.aborted) return;

        updateQueueItem(item.localId, {
          status: 'saving',
          phaseLabel: 'Übertrage Datei an Browser…',
          progressPct: 99,
          speedBps: 0,
        });

        const fileRes = await commandAdapter.downloadYoutubeJobFile(
          serverJobId,
          (loaded, total) => {
            updateQueueItem(item.localId, {
              downloadedBytes: loaded,
              totalBytes: total || loaded,
            });
          },
          ac.signal,
        );

        triggerBlobDownload(fileRes.blob, fileRes.filename);

        updateQueueItem(item.localId, {
          status: 'done',
          phaseLabel: 'Fertig gespeichert',
          progressPct: 100,
          downloadedBytes: fileRes.outputSizeBytes,
          totalBytes: fileRes.outputSizeBytes,
          filename: fileRes.filename,
          savedBlob: {blob: fileRes.blob, filename: fileRes.filename},
          speedBps: 0,
        });
      } catch (err) {
        if (ac.signal.aborted) {
          if (serverJobId) void commandAdapter.cancelYoutubeJob(serverJobId);
          updateQueueItem(item.localId, {
            status: 'cancelled',
            phaseLabel: 'Abgebrochen',
            speedBps: 0,
          });
          return;
        }
        updateQueueItem(item.localId, {
          status: 'error',
          phaseLabel: 'Fehler',
          error: err instanceof Error ? err.message : 'Download fehlgeschlagen.',
          speedBps: 0,
        });
      } finally {
        runningIdsRef.current.delete(item.localId);
        abortMapRef.current.delete(item.localId);
        // Trigger queue re-evaluation in case other items are waiting
        setQueue((prev) => [...prev]);
      }
    },
    [updateQueueItem],
  );

  // Dispatch queued downloads up to MAX_CONCURRENT_DOWNLOADS
  useEffect(() => {
    const activeCount = runningIdsRef.current.size;
    if (activeCount >= MAX_CONCURRENT_DOWNLOADS) return;

    const slots = MAX_CONCURRENT_DOWNLOADS - activeCount;
    const waiting = queue
      .filter((q) => q.status === 'queued' && !runningIdsRef.current.has(q.localId))
      .slice(0, slots);

    for (const next of waiting) {
      runningIdsRef.current.add(next.localId);
      void processQueueItem(next);
    }
  }, [queue, processQueueItem]);

  const enqueueDownload = useCallback(
    (entry: {
      url: string;
      title: string;
      thumbnailUrl?: string;
      mode: 'video' | 'mp3';
      itag?: number;
      mux?: boolean;
      maxHeight?: number;
      qualityText: string;
    }) => {
      const localId = `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const item: DownloadQueueItem = {
        localId,
        url: entry.url,
        title: entry.title,
        thumbnailUrl: entry.thumbnailUrl,
        mode: entry.mode,
        itag: entry.itag,
        mux: entry.mux,
        maxHeight: entry.maxHeight,
        qualityText: entry.qualityText,
        status: 'queued',
        phaseLabel: 'In Warteschlange…',
        progressPct: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        speedBps: 0,
      };
      setQueue((prev) => [item, ...prev]);
      setQueueMenuOpen(true);
    },
    [],
  );

  const handleCancelOrRemove = (item: DownloadQueueItem) => {
    const ac = abortMapRef.current.get(item.localId);
    if (ac) {
      ac.abort();
      if (item.serverJobId) void commandAdapter.cancelYoutubeJob(item.serverJobId);
      return;
    }
    setQueue((prev) => prev.filter((q) => q.localId !== item.localId));
  };

  const handleAnalyze = async (e?: React.FormEvent, forceMode?: 'video' | 'playlist') => {
    e?.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    setThumbFailed(false);

    const targetIsPlaylist =
      forceMode === 'playlist' ||
      (forceMode !== 'video' &&
        (lookupMode === 'playlist' || (lookupMode === 'auto' && isLikelyPlaylistUrl(trimmed))));

    try {
      if (targetIsPlaylist) {
        const pl = await commandAdapter.fetchYoutubePlaylist(trimmed);
        setPlaylistInfo(pl);
        setInfo(null);
        setSelectedVideoIds(new Set(pl.videos.map((v) => v.videoId)));
      } else {
        const data = await commandAdapter.fetchYoutubeInfo(trimmed);
        setInfo(data);
        setPlaylistInfo(null);
      }
    } catch (err) {
      setInfo(null);
      setPlaylistInfo(null);
      setError(
        err instanceof Error
          ? err.message
          : 'YouTube-Daten konnten nicht geladen werden.',
      );
    } finally {
      setLoading(false);
    }
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setUrl(text.trim());
    } catch {
      // clipboard permission denied
    }
  };

  const handleEnqueuePlaylist = (videosToQueue: YoutubePlaylistInfo['videos']) => {
    if (videosToQueue.length === 0) return;
    const preset = BATCH_PRESETS.find((p) => p.id === batchPreset) || BATCH_PRESETS[0];
    // Add in reverse order so item #1 appears at top of queue (processed first in FIFO if we append)
    const created: DownloadQueueItem[] = videosToQueue.map((v) => ({
      localId: `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${v.index}`,
      url: v.url,
      title: `${String(v.index).padStart(2, '0')} · ${v.title}`,
      thumbnailUrl: v.thumbnailUrl,
      mode: preset.mode,
      maxHeight: preset.maxHeight,
      mux: preset.mode === 'video',
      qualityText: preset.label,
      status: 'queued',
      phaseLabel: 'In Warteschlange…',
      progressPct: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      speedBps: 0,
    }));
    // Append playlist items in natural playlist order after existing items (or prepend as block)
    setQueue((prev) => [...prev, ...created]);
    setQueueMenuOpen(true);
  };

  const queueStats = useMemo(() => {
    let active = 0;
    let queued = 0;
    let done = 0;
    for (const q of queue) {
      if (
        q.status === 'downloading' ||
        q.status === 'muxing' ||
        q.status === 'transcoding' ||
        q.status === 'ready' ||
        q.status === 'saving'
      ) {
        active += 1;
      } else if (q.status === 'queued') {
        queued += 1;
      } else if (q.status === 'done') {
        done += 1;
      }
    }
    const avgPct =
      queue.length > 0
        ? Math.round(queue.reduce((acc, q) => acc + q.progressPct, 0) / queue.length)
        : 0;
    return {active, queued, done, total: queue.length, avgPct};
  }, [queue]);

  return (
    <div className="space-y-5">
      {/* URL Input Card */}
      <form
        onSubmit={(e) => void handleAnalyze(e)}
        className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950/70"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <label
              htmlFor="yt-url-input"
              className="block text-sm font-semibold text-zinc-950 dark:text-white"
            >
              YouTube-Link oder Playlist einfügen
            </label>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Unterstützt Einzelvideos, Shorts &amp; komplette Playlists (?list=PL…)
            </p>
          </div>

          <div className="flex rounded-lg border border-zinc-300 p-0.5 dark:border-zinc-700">
            {(
              [
                {id: 'auto', label: 'Auto'},
                {id: 'video', label: 'Einzelvideo'},
                {id: 'playlist', label: 'Playlist'},
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setLookupMode(m.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  lookupMode === m.id
                    ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
          <div className="relative flex-1">
            <input
              id="yt-url-input"
              type="url"
              required
              placeholder="https://www.youtube.com/watch?v=... oder .../playlist?list=..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className="w-full rounded-lg border border-zinc-300 bg-zinc-50 py-2.5 pl-4 pr-24 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-white dark:focus:bg-zinc-950"
            />
            <button
              type="button"
              onClick={handlePaste}
              className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 rounded border border-zinc-300 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <Clipboard className="h-3 w-3" />
              Einfügen
            </button>
          </div>

          <button
            type="submit"
            disabled={loading || !url.trim()}
            className="inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-zinc-950 px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            {loading ? 'Analysiere…' : 'Laden'}
          </button>
        </div>

        {loading && (
          <TaskProgressBar
            indeterminate
            compact
            className="mt-3"
            label={
              lookupMode === 'playlist'
                ? 'Lade Playlist-Metadaten von YouTube…'
                : 'Analysiere YouTube-Link & verfügbare Formate…'
            }
          />
        )}

        {info && hasAnyListParam(url) && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/60">
            <span className="text-zinc-600 dark:text-zinc-300">
              Dieser Link gehört zu einer Playlist. Möchtest du alle Videos der Playlist anzeigen?
            </span>
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleAnalyze(undefined, 'playlist')}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-900 px-2.5 py-1 text-[11px] font-semibold text-zinc-900 hover:bg-zinc-200 dark:border-zinc-200 dark:text-white dark:hover:bg-zinc-800"
            >
              <ListVideo className="h-3.5 w-3.5" />
              Ganze Playlist laden
            </button>
          </div>
        )}

        {error && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-300 bg-red-50/50 p-3.5 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </form>

      {/* Download-Menü mit Live-Progress-Bars */}
      <section className="rounded-xl border border-zinc-200 bg-white overflow-hidden dark:border-zinc-800 dark:bg-zinc-950/70">
        <div
          onClick={() => setQueueMenuOpen((o) => !o)}
          className="flex cursor-pointer flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900/40"
        >
          <div className="flex items-center gap-2.5">
            <Download className="h-4 w-4 text-zinc-800 dark:text-zinc-200" />
            <h3 className="text-xs font-semibold text-zinc-950 dark:text-white">
              Download-Menü &amp; Fortschritt ({queueStats.total})
            </h3>
            {queueStats.active > 0 && (
              <span className="inline-flex items-center gap-1 rounded bg-zinc-950 px-2 py-0.5 font-mono text-[10px] font-semibold text-white dark:bg-white dark:text-zinc-950">
                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                {queueStats.active} aktiv · {queueStats.avgPct}%
              </span>
            )}
            {queueStats.queued > 0 && (
              <span className="rounded border border-zinc-300 px-2 py-0.5 font-mono text-[10px] text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
                {queueStats.queued} wartend
              </span>
            )}
          </div>

          <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            {queue.some((q) => q.status === 'done' || q.status === 'cancelled' || q.status === 'error') && (
              <button
                type="button"
                onClick={() =>
                  setQueue((prev) =>
                    prev.filter(
                      (q) => q.status !== 'done' && q.status !== 'cancelled' && q.status !== 'error',
                    ),
                  )
                }
                className="inline-flex items-center gap-1 rounded border border-zinc-300 px-2.5 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <Trash2 className="h-3 w-3" />
                Erledigte leeren
              </button>
            )}
            <button
              type="button"
              onClick={() => setQueueMenuOpen((o) => !o)}
              className="rounded border border-zinc-300 p-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              {queueMenuOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {queueMenuOpen && (
          <div>
            {queue.length === 0 ? (
              <div className="px-5 py-4 text-center text-xs text-zinc-500 dark:text-zinc-400">
                Keine aktiven Downloads. Starte ein Einzelvideo, eine MP3 oder eine Playlist — alle Fortschrittsbalken erscheinen hier.
              </div>
            ) : (
              <div className="max-h-[340px] divide-y divide-zinc-200 overflow-y-auto dark:divide-zinc-800">
                {queue.map((item) => {
                  const isRunning =
                    item.status === 'downloading' ||
                    item.status === 'muxing' ||
                    item.status === 'transcoding' ||
                    item.status === 'ready' ||
                    item.status === 'saving';
                  const barColor =
                    item.status === 'done'
                      ? 'bg-emerald-500'
                      : item.status === 'error'
                        ? 'bg-red-500'
                        : item.status === 'cancelled'
                          ? 'bg-zinc-400'
                          : 'bg-zinc-950 dark:bg-white';

                  return (
                    <div key={item.localId} className="px-5 py-3 space-y-2">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2.5">
                          {item.status === 'done' ? (
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                          ) : item.status === 'error' ? (
                            <AlertCircle className="h-4 w-4 shrink-0 text-red-500" />
                          ) : item.status === 'queued' ? (
                            <Clock className="h-4 w-4 shrink-0 text-zinc-400" />
                          ) : isRunning ? (
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-zinc-800 dark:text-zinc-200" />
                          ) : (
                            <X className="h-4 w-4 shrink-0 text-zinc-400" />
                          )}
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                              {item.title}
                            </p>
                            <p className="truncate font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                              {item.qualityText} · {item.phaseLabel}
                              {item.engine ? ` · ${item.engine}` : ''}
                              {item.totalBytes > 0
                                ? ` (${formatBytes(item.downloadedBytes)} / ${formatBytes(item.totalBytes)})`
                                : item.downloadedBytes > 0
                                  ? ` (${formatBytes(item.downloadedBytes)})`
                                  : ''}
                              {item.speedBps > 0 ? ` · ${formatBytes(item.speedBps)}/s` : ''}
                              {item.status === 'downloading' &&
                              item.speedBps > 1024 &&
                              item.totalBytes > item.downloadedBytes
                                ? ` · ETA ${formatDuration(Math.ceil((item.totalBytes - item.downloadedBytes) / item.speedBps))}`
                                : ''}
                            </p>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <span className="font-mono text-xs font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                            {item.progressPct}%
                          </span>
                          {item.status === 'done' && item.savedBlob && (
                            <button
                              type="button"
                              onClick={() =>
                                triggerBlobDownload(
                                  item.savedBlob!.blob,
                                  item.savedBlob!.filename,
                                )
                              }
                              title="Datei erneut speichern"
                              className="rounded border border-zinc-300 p-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {(item.status === 'error' || item.status === 'cancelled') && (
                            <button
                              type="button"
                              onClick={() =>
                                updateQueueItem(item.localId, {
                                  status: 'queued',
                                  phaseLabel: 'In Warteschlange…',
                                  progressPct: 0,
                                  downloadedBytes: 0,
                                  error: undefined,
                                })
                              }
                              title="Erneut versuchen"
                              className="rounded border border-zinc-300 p-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleCancelOrRemove(item)}
                            title={isRunning ? 'Download abbrechen' : 'Aus Liste entfernen'}
                            className="rounded border border-zinc-300 p-1 text-zinc-500 hover:text-red-500 dark:border-zinc-700"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Progress Bar */}
                      <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                        <div
                          className={`h-full transition-all duration-300 ${barColor}`}
                          style={{width: `${Math.max(item.status === 'queued' ? 0 : 2, Math.min(100, item.progressPct))}%`}}
                        />
                      </div>

                      {item.error && (
                        <p className="text-[11px] text-red-500">{item.error}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Playlist View */}
      {playlistInfo ? (
        <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden dark:border-zinc-800 dark:bg-zinc-950/70">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 p-5 dark:border-zinc-800">
            <div className="flex min-w-0 items-center gap-4">
              {playlistInfo.thumbnailUrl && (
                <img
                  src={playlistInfo.thumbnailUrl}
                  alt={playlistInfo.title}
                  referrerPolicy="no-referrer"
                  className="h-16 w-28 shrink-0 rounded-lg object-cover bg-zinc-900"
                />
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  <ListVideo className="h-3.5 w-3.5" />
                  Playlist ({playlistInfo.videos.length} Videos)
                </div>
                <h3 className="truncate text-base font-semibold text-zinc-950 dark:text-white">
                  {playlistInfo.title}
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {playlistInfo.author}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={batchPreset}
                onChange={(e) => setBatchPreset(e.target.value as BatchPresetId)}
                className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-medium dark:border-zinc-700 dark:bg-zinc-900"
              >
                {BATCH_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={selectedVideoIds.size === 0}
                onClick={() =>
                  handleEnqueuePlaylist(
                    playlistInfo.videos.filter((v) => selectedVideoIds.has(v.videoId)),
                  )
                }
                className="inline-flex items-center gap-2 rounded-lg bg-zinc-950 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
              >
                <Download className="h-3.5 w-3.5" />
                Ausgewählte laden ({selectedVideoIds.size})
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between border-b border-zinc-200 bg-zinc-50 px-5 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/40">
            <span className="text-zinc-600 dark:text-zinc-400">
              {selectedVideoIds.size} von {playlistInfo.videos.length} Videos ausgewählt
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setSelectedVideoIds(new Set(playlistInfo.videos.map((v) => v.videoId)))
                }
                className="font-medium text-zinc-800 hover:underline dark:text-zinc-200"
              >
                Alle auswählen
              </button>
              <span className="text-zinc-400">·</span>
              <button
                type="button"
                onClick={() => setSelectedVideoIds(new Set())}
                className="font-medium text-zinc-600 hover:underline dark:text-zinc-400"
              >
                Keine
              </button>
            </div>
          </div>

          <div className="max-h-[480px] divide-y divide-zinc-200 overflow-y-auto dark:divide-zinc-800">
            {playlistInfo.videos.map((vid) => {
              const checked = selectedVideoIds.has(vid.videoId);
              return (
                <div
                  key={`${vid.index}-${vid.videoId}`}
                  className="flex items-center justify-between gap-3 px-5 py-2.5 hover:bg-zinc-50 dark:hover:bg-zinc-900/40"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedVideoIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(vid.videoId)) next.delete(vid.videoId);
                        else next.add(vid.videoId);
                        return next;
                      })
                    }
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    {checked ? (
                      <CheckSquare className="h-4 w-4 shrink-0 text-zinc-950 dark:text-white" />
                    ) : (
                      <Square className="h-4 w-4 shrink-0 text-zinc-400" />
                    )}
                    <span className="w-6 shrink-0 font-mono text-[11px] text-zinc-400">
                      #{vid.index}
                    </span>
                    {vid.thumbnailUrl && (
                      <img
                        src={vid.thumbnailUrl}
                        alt={vid.title}
                        referrerPolicy="no-referrer"
                        className="h-10 w-16 shrink-0 rounded object-cover bg-zinc-900"
                      />
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                        {vid.title}
                      </p>
                      <p className="truncate font-mono text-[11px] text-zinc-500">
                        {vid.author}
                        {vid.durationSeconds > 0 ? ` · ${formatDuration(vid.durationSeconds)}` : ''}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleEnqueuePlaylist([vid])}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-zinc-300 px-2.5 py-1.5 text-[11px] font-medium text-zinc-800 hover:bg-zinc-950 hover:text-white dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-white dark:hover:text-zinc-950"
                  >
                    <Download className="h-3 w-3" />
                    Laden
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : info ? (
        /* Single Video View */
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Preview Summary */}
          <div className="lg:col-span-5 rounded-xl border border-zinc-200 bg-white overflow-hidden dark:border-zinc-800 dark:bg-zinc-950/70">
            <div className="aspect-video w-full bg-zinc-100 dark:bg-zinc-900">
              {info.thumbnailUrl && !thumbFailed ? (
                <img
                  src={info.thumbnailUrl}
                  alt={info.title}
                  referrerPolicy="no-referrer"
                  onError={() => setThumbFailed(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-zinc-400">
                  <Film className="h-8 w-8" />
                  <span className="text-xs">Keine Vorschau verfügbar</span>
                </div>
              )}
            </div>

            <div className="p-5 space-y-3">
              <h3 className="text-base font-semibold leading-snug text-zinc-950 dark:text-white">
                {info.title}
              </h3>
              <p className="font-mono text-xs text-zinc-500 dark:text-zinc-400">
                {info.author} · {formatDuration(info.durationSeconds)} ·{' '}
                {Number(info.viewCount || 0).toLocaleString('de-DE')} Aufrufe
              </p>

              <div className="pt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const bestVideoWithAudio =
                      info.formats.find((f) => f.hasVideo && f.hasAudio) ||
                      info.formats.find((f) => f.hasVideo);
                    enqueueDownload({
                      url: url.trim(),
                      title: info.title,
                      thumbnailUrl: info.thumbnailUrl,
                      mode: 'video',
                      itag: bestVideoWithAudio?.itag,
                      mux: bestVideoWithAudio ? !bestVideoWithAudio.hasAudio || Boolean(bestVideoWithAudio.needsMux) : true,
                      qualityText: bestVideoWithAudio?.hasAudio
                        ? bestVideoWithAudio.label
                        : `${bestVideoWithAudio?.qualityLabel || 'Bestes'} · Video + Audio (MP4)`,
                    });
                  }}
                  className="inline-flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
                >
                  <Film className="h-4 w-4" />
                  Video + Audio (MP4)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    enqueueDownload({
                      url: url.trim(),
                      title: info.title,
                      thumbnailUrl: info.thumbnailUrl,
                      mode: 'mp3',
                      qualityText: 'MP3 Audio (320 kbps)',
                    })
                  }
                  className="inline-flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-zinc-300 px-4 py-2.5 text-xs font-semibold text-zinc-900 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-100 dark:hover:bg-zinc-800"
                >
                  <Music className="h-4 w-4" />
                  MP3 Audio (320 kbps)
                </button>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-300 px-3.5 py-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Original
                </a>
              </div>

              {info.ffmpegAvailable === false && (
                <div className="rounded-lg border border-amber-300 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
                  Hinweis: FFmpeg wurde auf diesem System aktuell nicht erkannt. Video + Audio Kombinations-Streams sind dadurch vorübergehend deaktiviert.
                </div>
              )}
            </div>
          </div>

          {/* Available Streams Table */}
          <div className="lg:col-span-7 rounded-xl border border-zinc-200 bg-white overflow-hidden dark:border-zinc-800 dark:bg-zinc-950/70">
            <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Verfügbare Streams ({info.formats.length})
              </h3>
            </div>

            <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {info.formats.map((fmt) => (
                <div
                  key={`${fmt.itag}-${fmt.needsMux ? 'mux' : 'raw'}`}
                  className="flex items-center justify-between gap-4 px-5 py-3 hover:bg-zinc-50 dark:hover:bg-zinc-900/50"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {fmt.hasVideo ? (
                      <Film className="h-4 w-4 shrink-0 text-zinc-700 dark:text-zinc-300" />
                    ) : (
                      <Music className="h-4 w-4 shrink-0 text-zinc-500 dark:text-zinc-400" />
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                        {fmt.label}
                      </p>
                      <p className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                        itag {fmt.itag}
                        {fmt.needsMux ? ' · Video + Audio beim Download zusammengeführt' : ''}
                        {fmt.approxSizeBytes ? ` · ~${formatBytes(fmt.approxSizeBytes)}` : ''}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      enqueueDownload({
                        url: url.trim(),
                        title: info.title,
                        thumbnailUrl: info.thumbnailUrl,
                        mode: 'video',
                        itag: fmt.itag,
                        mux: fmt.needsMux,
                        qualityText: fmt.label,
                      })
                    }
                    className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 transition-colors hover:bg-zinc-900 hover:text-white dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-white dark:hover:text-zinc-950"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        !loading && (
          <div className="rounded-xl border border-zinc-200 bg-white px-6 py-10 text-center dark:border-zinc-800 dark:bg-zinc-950/70">
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              Noch kein Video oder Playlist geladen
            </p>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Füge oben eine YouTube-Video- oder Playlist-URL ein, um Qualitätsstufen, Batch-Downloads und Live-Fortschrittsbalken zu nutzen.
            </p>
          </div>
        )
      )}
    </div>
  );
}
