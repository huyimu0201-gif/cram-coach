import React, { useMemo, useState } from 'react';
import { Check, Copy, FileText, ShieldAlert, Terminal } from 'lucide-react';
import { highlightCode } from '@/lib/codeHighlight';
import type { Lang } from '@/lib/types';
import { cn } from '@/lib/utils';
import { toast } from '@/components/ui/sonner';

export interface CodeSnippetCardProps {
  language: string;
  source: string;
  suspiciousLines?: readonly number[];
  cite?: string;
  onOpenPage?: () => void;
  lang?: Lang;
  className?: string;
}

/**
 * Pure React cybersec / packet / log / code evidence card powered by offline codeHighlight.ts.
 * Never executes scripts or injects HTML.
 */
export const CodeSnippetCard = React.memo(function CodeSnippetCard({
  language,
  source,
  suspiciousLines,
  cite,
  onOpenPage,
  lang = 'zh',
  className,
}: CodeSnippetCardProps) {
  const [copied, setCopied] = useState(false);

  const normalizedSource = useMemo(
    () => source.replace(/\r\n/g, '\n').replace(/\n+$/, ''),
    [source],
  );

  const lines = useMemo(
    () => highlightCode(normalizedSource, language, suspiciousLines),
    [normalizedSource, language, suspiciousLines],
  );
  const suspiciousCount = useMemo(
    () => lines.filter((l) => l.suspicious).length,
    [lines],
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(source.trimEnd());
      setCopied(true);
      toast.success(lang === 'zh' ? '已复制纯文本证据片段' : 'Copied snippet');
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(lang === 'zh' ? '复制失败，请手动选中' : 'Copy failed');
    }
  };

  return (
    <div
      data-testid="code-snippet-card"
      className={cn(
        'overflow-hidden rounded-2xl border border-[var(--line-strong)] bg-[var(--side)] shadow-xs',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] px-3.5 py-2 text-[11px]">
        <div className="flex items-center gap-2 min-w-0">
          <Terminal className="size-3.5 text-[var(--accent)] shrink-0" />
          <span className="font-mono font-bold uppercase tracking-wide text-[var(--ink)]">
            {language || 'text'}
          </span>
          {suspiciousCount > 0 ? (
            <span className="cc-badge-danger inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold">
              <ShieldAlert className="size-3" />
              <span>{lang === 'zh' ? `${suspiciousCount} 行告警` : `${suspiciousCount} alert`}</span>
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {cite && onOpenPage ? (
            <button
              type="button"
              onClick={onOpenPage}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--card)] px-2 py-0.5 font-mono text-[10px] text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
            >
              <FileText className="size-2.5" />
              <span>{cite}</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-0.5 text-[10px] text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
          >
            {copied ? <Check className="size-3 text-[var(--good)]" /> : <Copy className="size-3" />}
            <span>{copied ? (lang === 'zh' ? '已复制' : 'Copied') : lang === 'zh' ? '复制' : 'Copy'}</span>
          </button>
        </div>
      </div>

      <pre className="m-0 overflow-x-auto px-3 py-3 font-mono text-[12.5px] leading-relaxed">
        <code>
          {lines.map((line) => (
            <div
              key={line.lineNumber}
              data-line={line.lineNumber}
              data-suspicious={line.suspicious ? 'true' : undefined}
              className="flex min-w-max items-baseline gap-3 px-1"
            >
              <span className="w-6 shrink-0 select-none text-right text-[10.5px] text-[var(--mute)]/70 cc-tabular">
                {line.lineNumber}
              </span>
              <span className="whitespace-pre">
                {line.tokens.map((token, idx) => (
                  <span key={idx} data-token={token.kind}>
                    {token.text}
                  </span>
                ))}
              </span>
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
});
