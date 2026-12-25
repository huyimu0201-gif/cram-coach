import { useCallback } from 'react';
import { useDropzone, type Accept, type FileRejection } from 'react-dropzone';
import { Upload } from 'lucide-react';
import { playSound } from '@/lib/prismSound';
import { cn } from '@/lib/utils';

export interface DropzoneFieldProps {
  onFiles: (files: File[]) => void;
  onReject?: (message: string) => void;
  accept?: Accept;
  maxSize?: number;
  multiple?: boolean;
  disabled?: boolean;
  compact?: boolean;
  title?: string;
  hint?: string;
  testId?: string;
  className?: string;
  children?: React.ReactNode;
}

/**
 * CSP-safe wrapper around `react-dropzone`.
 * Uses Tailwind `sr-only` on the file input (zero inline style attributes).
 */
export function DropzoneField({
  onFiles,
  onReject,
  accept,
  maxSize,
  multiple = false,
  disabled = false,
  compact = false,
  title,
  hint,
  testId,
  className,
  children,
}: DropzoneFieldProps) {
  const handleDrop = useCallback(
    (accepted: File[], rejected: FileRejection[]) => {
      if (rejected.length > 0 && onReject) {
        const first = rejected[0];
        const msg = first.errors.map((e) => e.message).join('; ') || 'Invalid file';
        onReject(`${first.file.name}: ${msg}`);
      }
      if (accepted.length > 0) {
        playSound('glint');
        onFiles(accepted);
      }
    },
    [onFiles, onReject],
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: handleDrop,
    accept,
    maxSize,
    multiple,
    disabled,
  });

  return (
    <div
      {...getRootProps()}
      data-testid={testId}
      className={cn(
        'group rounded-2xl border-2 border-dashed transition-all duration-200 cursor-pointer select-none',
        compact ? 'px-3 py-2.5' : 'px-4 py-6 text-center',
        isDragActive
          ? 'cc-dropzone--active'
          : 'border-[var(--line-strong)] bg-[var(--paper)]/70 hover:border-[var(--accent)]/70',
        disabled && 'opacity-55 cursor-not-allowed',
        className,
      )}
    >
      <input {...getInputProps({ className: 'sr-only', style: undefined })} />
      {children ? (
        children
      ) : (
        <div className={cn('flex items-center gap-2', compact ? 'flex-row' : 'flex-col')}>
          <div className="flex size-8 items-center justify-center rounded-xl bg-[var(--tint)] text-[var(--accent)] shrink-0">
            <Upload className="size-4" />
          </div>
          <div className={cn('min-w-0', !compact && 'space-y-0.5')}>
            {title ? <div className="text-xs font-semibold text-[var(--ink)]">{title}</div> : null}
            {hint ? <div className="text-[11px] text-[var(--mute)]">{hint}</div> : null}
          </div>
        </div>
      )}
    </div>
  );
}
