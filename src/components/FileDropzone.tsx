import React, {useRef, useState} from 'react';
import {Upload} from 'lucide-react';

interface FileDropzoneProps {
  accept: string;
  multiple?: boolean;
  title: string;
  subtitle: string;
  onFiles: (files: File[]) => void;
  compact?: boolean;
}

export function FileDropzone({
  accept,
  multiple = false,
  title,
  subtitle,
  onFiles,
  compact = false,
}: FileDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFileList = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const files = Array.from(list);
    onFiles(multiple ? files : [files[0]]);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => inputRef.current?.click()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        handleFileList(e.dataTransfer.files);
      }}
      className={`group relative flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 dark:focus-visible:ring-white ${
        compact ? 'px-6 py-6' : 'px-8 py-12'
      } ${
        dragging
          ? 'border-zinc-900 bg-zinc-200/70 dark:border-white dark:bg-zinc-800/80'
          : 'border-zinc-300 bg-zinc-100/60 hover:border-zinc-500 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900/40 dark:hover:border-zinc-600 dark:hover:bg-zinc-900/70'
      }`}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="hidden"
        onChange={(e) => {
          handleFileList(e.target.files);
          e.target.value = '';
        }}
      />
      <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-zinc-300 bg-white text-zinc-900 transition-transform duration-150 group-hover:scale-105 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100">
        <Upload className="h-4 w-4" />
      </div>
      <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{title}</p>
      <p className="mt-1 text-center text-xs text-zinc-500 dark:text-zinc-400">{subtitle}</p>
    </div>
  );
}
