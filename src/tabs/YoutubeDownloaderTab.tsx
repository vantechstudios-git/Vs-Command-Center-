import React, {useState} from 'react';
import {
  Download,
  Search,
  Clipboard,
  Music,
  Film,
  Loader2,
  AlertCircle,
  ExternalLink,
} from 'lucide-react';
import {commandAdapter} from '../core/runtimeAdapter';
import type {YoutubeVideoInfo} from '../shared/types';
import {formatBytes, formatDuration} from '../utils/formatters';

export function YoutubeDownloaderTab() {
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<YoutubeVideoInfo | null>(null);
  const [thumbFailed, setThumbFailed] = useState(false);

  const handleAnalyze = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    setThumbFailed(false);

    try {
      const data = await commandAdapter.fetchYoutubeInfo(trimmed);
      setInfo(data);
    } catch (err) {
      setInfo(null);
      setError(err instanceof Error ? err.message : 'Video konnte nicht geladen werden.');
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

  const triggerStreamDownload = (mode: 'video' | 'mp3', itag?: number) => {
    if (!url.trim()) return;
    const downloadUrl = commandAdapter.getYoutubeDownloadUrl(url.trim(), mode, itag);
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = '';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-6">
      {/* URL Input Card */}
      <form
        onSubmit={handleAnalyze}
        className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-950/70"
      >
        <label
          htmlFor="yt-url-input"
          className="block text-sm font-semibold text-zinc-950 dark:text-white"
        >
          YouTube-Link einfügen
        </label>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Unterstützt youtube.com/watch?v=…, youtu.be/… und youtube.com/shorts/…
        </p>

        <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
          <div className="relative flex-1">
            <input
              id="yt-url-input"
              type="url"
              required
              placeholder="https://www.youtube.com/watch?v=..."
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
            {loading ? 'Analysiere…' : 'Formate laden'}
          </button>
        </div>

        {error && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-300 bg-red-50/50 p-3.5 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </form>

      {/* Video Info + Format Selection */}
      {info ? (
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
                  onClick={() => triggerStreamDownload('mp3')}
                  className="inline-flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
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
                  key={fmt.itag}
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
                        {fmt.approxSizeBytes ? ` · ~${formatBytes(fmt.approxSizeBytes)}` : ''}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => triggerStreamDownload('video', fmt.itag)}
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
              Noch kein Video geladen
            </p>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Füge oben eine YouTube-URL ein, um Qualitätsstufen, Videodetails und MP3-Extraktion anzuzeigen.
            </p>
          </div>
        )
      )}
    </div>
  );
}
