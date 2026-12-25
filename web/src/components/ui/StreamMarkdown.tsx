import React, { useEffect, useMemo, useRef } from 'react';
import { ensureMathStyles } from '@/lib/mathStyles';
import { createBlockStream, createRenderCache } from '@/lib/renderCache';
import { highlightCode, type CodeLine } from '@/lib/codeHighlight';
import remend from '@/lib/remend';
import type { Lang, PageRecord } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Check, Copy, FileText } from 'lucide-react';
import { toast } from '@/components/ui/sonner';

// Pure React virtual DOM Markdown + KaTeX renderer.
// Never uses innerHTML or dangerouslySetInnerHTML. KaTeX runs with trust: false.

const INLINE_TOKEN =
  /\\[\\`*$_~|]|`[^`\n]+`|\$\$(?:\\[\s\S]|[^\\$])+\$\$|\$(?:\\[^\n]|[^\\$\n])+\$|\((?:[^()\n]|\([^()\n]*\)){1,512} p\.\d+\)|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|🟡|⚠️?/gu;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*(.*)$/;
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.+)$/;
const ITEM_RE = /^(\s*)([-+*]|\d{1,9}[.)])\s+(.+)$/;
const QUOTE_RE = /^ {0,3}>\s?/;
const DELIM_RE = /^:?-{3,}:?$/;

const formulas = createRenderCache<HTMLSpanElement>(96, 16000);
const markdown = createRenderCache<React.ReactNode[]>(160);
const code = createRenderCache<CodeLine[]>(64, 80000);

const MathFormula = React.memo(function MathFormula({ tex, displayMode }: { tex: string; displayMode: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let cancelled = false;
    node.textContent = displayMode ? `$$${tex}$$` : `$${tex}$`;
    void Promise.all([import('katex'), ensureMathStyles()]).then(([{ default: katex }]) => {
      if (cancelled) return;
      const template = formulas.read(`${Number(displayMode)}:${tex}`, () => {
        const span = document.createElement('span');
        // Keep KaTeX's CSSOM-based HTML renderer and untrusted TeX settings.
        katex.render(tex, span, {
          displayMode, output: 'html', trust: false, throwOnError: true,
          strict: 'ignore', maxExpand: 500, maxSize: 20, macros: {},
        });
        return span;
      });
      node.replaceChildren(...Array.from(template.childNodes, child => child.cloneNode(true)));
    }).catch(() => { /* Keep literal TeX if the asset or formula fails. */ });
    return () => { cancelled = true; };
  }, [tex, displayMode]);

  return (
    <span
      ref={ref}
      aria-label={tex}
      className={displayMode ? 'block my-2 overflow-x-auto' : 'inline-block align-baseline'}
    />
  );
});

const CodeBlock = React.memo(function CodeBlock({
  language,
  source,
  lang,
}: {
  language: string;
  source: string;
  lang: Lang;
}) {
  const [copied, setCopied] = React.useState(false);

  const lines = useMemo(() => code.read(`${language}\n${source}`, () => highlightCode(source, language)), [source, language]);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(source);
      setCopied(true);
      toast.success(lang === 'zh' ? '已复制代码' : 'Code copied');
      setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error(lang === 'zh' ? '复制失败，请手动选中' : 'Copy failed');
    }
  };

  return (
    <div className="my-2.5 overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--side)]">
      <div className="flex items-center justify-between border-b border-[var(--line)] px-3 py-1.5 text-xs text-[var(--mute)]">
        <span className="font-mono">{language || (lang === 'zh' ? '代码' : 'Code')}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-[var(--mute)] hover:bg-[var(--card)] hover:text-[var(--ink)] transition-colors cursor-pointer"
        >
          {copied ? <Check className="size-3.5 text-[var(--good)]" /> : <Copy className="size-3.5" />}
          <span>{copied ? (lang === 'zh' ? '已复制' : 'Copied') : lang === 'zh' ? '复制' : 'Copy'}</span>
        </button>
      </div>
      <pre className="!m-0 !border-0 !rounded-none !bg-transparent px-3.5 py-3 text-[13px] leading-relaxed overflow-x-auto">
        <code>{lines.map(({ lineNumber, tokens, suspicious }, index) => (
          <React.Fragment key={lineNumber}>
            {index > 0 ? '\n' : null}
            <span data-line={lineNumber} data-suspicious={suspicious || undefined}>
              {tokens.map((token, i) => <span key={i} data-token={token.kind}>{token.text}</span>)}
            </span>
          </React.Fragment>
        ))}</code>
      </pre>
    </div>
  );
});

function splitCells(line: string): string[] {
  const row = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  const parts: string[] = [];
  let start = 0;
  for (const m of row.matchAll(/\\.|`[^`]*`|\$\$[^$]*\$\$|\$[^$]*\$|\|/g)) {
    if (m[0] !== '|') continue;
    parts.push(row.slice(start, m.index).trim());
    start = (m.index ?? 0) + 1;
  }
  parts.push(row.slice(start).trim());
  return parts;
}

function isTableStart(lines: string[], i: number): boolean {
  if (!lines[i]?.includes('|') || !lines[i + 1]?.includes('|')) return false;
  const parts = splitCells(lines[i + 1]);
  return parts.every((s) => DELIM_RE.test(s)) && parts.length === splitCells(lines[i]).length;
}

export interface StreamMarkdownProps {
  content: string;
  streaming?: boolean;
  pages?: PageRecord[];
  onOpenPage?: (pageId: number, cite?: string) => void;
  lang?: Lang;
  className?: string;
}

const noPages: PageRecord[] = [];
export const StreamMarkdown = React.memo(function StreamMarkdown({
  content, streaming = false, pages = noPages, onOpenPage, lang = 'zh', className,
}: StreamMarkdownProps) {
  const [split] = React.useState(() => createBlockStream());
  const { completed, tail } = useMemo(() => split(String(content ?? '').replace(/\r\n?/g, '\n')), [split, content]);
  const props = { pages, onOpenPage, lang };
  return (
    <div className={cn('cc-md', className)}>
      {completed.map((block, index) => <MarkdownBlock key={index} {...props} content={block} />)}
      {tail && <MarkdownBlock key="tail" {...props} content={tail} streaming={streaming} />}
    </div>
  );
});

const MarkdownBlock = React.memo(function MarkdownBlock({
  content,
  streaming = false,
  pages = noPages,
  onOpenPage,
  lang = 'zh',
}: StreamMarkdownProps) {
  // Apply Streamdown's remend heuristic when streaming to eliminate flicker on unclosed bold/code/math.
  const prepared = useMemo(() => {
    const raw = String(content ?? '').replace(/\r\n?/g, '\n');
    if (!streaming || !raw) return raw;
    try {
      return remend(raw, {
        bold: true,
        italic: true,
        inlineCode: true,
        katex: true,
        inlineKatex: true,
        cjkAutolinkBoundary: true,
      });
    } catch {
      return raw;
    }
  }, [content, streaming]);

  const sourceMap = useMemo(() => {
    const map = new Map<string, PageRecord[]>();
    for (const p of pages) {
      const cite = `(${p.filename} p.${p.num})`;
      const arr = map.get(cite) ?? [];
      arr.push(p);
      map.set(cite, arr);
    }
    return map;
  }, [pages]);

  const renderInline = (value: string, depth = 0, keyPrefix = 'in'): React.ReactNode[] => {
    const nodes: React.ReactNode[] = [];
    let start = 0;
    let idx = 0;
    for (const m of value.matchAll(INLINE_TOKEN)) {
      const matchIdx = m.index ?? 0;
      if (matchIdx > start) {
        nodes.push(value.slice(start, matchIdx));
      }
      const token = m[0];
      start = matchIdx + token.length;
      const k = `${keyPrefix}-${idx++}`;

      if (token.startsWith('\\')) {
        nodes.push(token.slice(1));
      } else if (token.startsWith('`')) {
        nodes.push(<code key={k}>{token.slice(1, -1)}</code>);
      } else if (token.startsWith('$$')) {
        nodes.push(<MathFormula key={k} tex={token.slice(2, -2)} displayMode />);
      } else if (token.startsWith('$')) {
        nodes.push(<MathFormula key={k} tex={token.slice(1, -1)} displayMode={false} />);
      } else if (token.startsWith('(')) {
        const matches = sourceMap.get(token);
        if (matches && matches.length > 0 && onOpenPage) {
          nodes.push(
            <button
              key={k}
              type="button"
              onClick={() => onOpenPage(matches[0].id, token)}
              title={lang === 'zh' ? '点击定位原页' : 'Open source page'}
              className="mx-0.5 inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--tint)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:border-[var(--accent)] transition-colors align-baseline cursor-pointer"
            >
              <FileText className="size-3 shrink-0" />
              <span>{token.slice(1, -1)}</span>
            </button>,
          );
        } else {
          nodes.push(
            <span
              key={k}
              className={cn(
                'mx-0.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium align-baseline',
                matches
                  ? 'bg-[var(--tint)] text-[var(--accent)]'
                  : 'bg-[var(--side)] text-[var(--mute)]',
              )}
            >
              {token.slice(1, -1)}
            </span>,
          );
        }
      } else if (token === '🟡' || token.startsWith('⚠')) {
        const isExtra = token === '🟡';
        const title = isExtra
          ? lang === 'zh'
            ? '资料外补充'
            : 'Supplement'
          : lang === 'zh'
            ? 'AI 推断，需核实'
            : 'AI inference, verify';
        nodes.push(
          <span
            key={k}
            role="img"
            aria-label={title}
            title={title}
            className={cn(
              'mx-0.5 inline-flex items-center rounded-md px-1 text-xs font-medium',
              isExtra ? 'bg-[var(--warn-tint)] text-[var(--warn)]' : 'bg-[var(--danger-tint)] text-[var(--danger)]',
            )}
          >
            {token}
          </span>,
        );
      } else if (depth < 3) {
        if (token.startsWith('~~')) {
          nodes.push(<del key={k}>{renderInline(token.slice(2, -2), depth + 1, k)}</del>);
        } else if (token.startsWith('**')) {
          nodes.push(<strong key={k}>{renderInline(token.slice(2, -2), depth + 1, k)}</strong>);
        } else {
          nodes.push(<em key={k}>{renderInline(token.slice(1, -1), depth + 1, k)}</em>);
        }
      } else {
        nodes.push(token);
      }
    }
    if (start < value.length) {
      nodes.push(value.slice(start));
    }
    return nodes;
  };

  const renderProse = (value: string, keyPrefix: string): React.ReactNode => {
    const arrow = /(?:→|->)\s*(?=[✓✔✅])/u.exec(value);
    if (arrow && value.slice(0, arrow.index).includes('❌')) {
      return (
        <>
          <span className="text-[var(--danger)]">
            {renderInline(value.slice(0, arrow.index).trimEnd(), 0, `${keyPrefix}-w`)}
          </span>{' '}
          <span className="text-[var(--good)] font-medium">
            {renderInline(value.slice(arrow.index), 0, `${keyPrefix}-r`)}
          </span>
        </>
      );
    }
    const isWrong = /^(?:⚠️?\s*)?❌/u.test(value);
    const isRight = /^(?:→\s*)?[✓✔✅]/u.test(value);
    return (
      <span className={cn(isWrong && 'text-[var(--danger)]', isRight && 'text-[var(--good)]')}>
        {renderInline(value, 0, keyPrefix)}
      </span>
    );
  };

  const parse = () => {
    const lines = prepared.split('\n');
    const out: React.ReactNode[] = [];
    let i = 0;

    const parseList = (first: RegExpExecArray, depth: number, keyPrefix: string): React.ReactNode => {
      const ordered = /^\d/.test(first[2]);
      const indent = first[1].length;
      const startNum = ordered ? parseInt(first[2], 10) : undefined;
      const items: React.ReactNode[] = [];
      let itemIdx = 0;
      while (i < lines.length) {
        const next = ITEM_RE.exec(lines[i]);
        if (!next || next[1].length < indent) break;
        if (next[1].length > indent) {
          if (depth >= 8) break;
          const nested = parseList(next, depth + 1, `${keyPrefix}-n${itemIdx}`);
          if (items.length > 0) {
            const last = items.pop();
            items.push(
              <li key={`${keyPrefix}-li-${itemIdx}-wrap`}>
                {last}
                {nested}
              </li>,
            );
          } else {
            items.push(<li key={`${keyPrefix}-li-${itemIdx}-nest`}>{nested}</li>);
          }
          itemIdx++;
        } else {
          if (ordered !== /^\d/.test(next[2])) break;
          const contentText = next[3];
          i++;
          items.push(
            <li key={`${keyPrefix}-li-${itemIdx}`}>
              {renderProse(contentText, `${keyPrefix}-li-${itemIdx}`)}
            </li>,
          );
          itemIdx++;
        }
      }
      return ordered ? (
        <ol key={keyPrefix} start={startNum}>
          {items}
        </ol>
      ) : (
        <ul key={keyPrefix}>{items}</ul>
      );
    };

    let bIdx = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      const key = `b-${bIdx++}`;
      const block = FENCE_RE.exec(line);
      const heading = HEADING_RE.exec(line);
      const bullet = ITEM_RE.exec(line);

      if (block) {
        i++;
        const start = i;
        while (i < lines.length) {
          const marker = lines[i].trim();
          if (marker.startsWith(block[1]) && /^(?:`+|~+)$/.test(marker)) break;
          i++;
        }
        out.push(
          <CodeBlock key={key} language={block[2]} source={lines.slice(start, i).join('\n')} lang={lang} />,
        );
        i++;
      } else if (heading) {
        const level = Math.min(6, Math.max(1, heading[1].length));
        const HeadingTag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
        out.push(<HeadingTag key={key}>{renderInline(heading[2], 0, key)}</HeadingTag>);
        i++;
      } else if (isTableStart(lines, i)) {
        const headers = splitCells(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes('|') && !FENCE_RE.test(lines[i])) {
          rows.push(splitCells(lines[i++]));
        }
        out.push(
          <div key={key} className="my-2.5 overflow-x-auto rounded-xl border border-[var(--line)]">
            <table className="!m-0">
              <thead>
                <tr>
                  {headers.map((h, hi) => (
                    <th key={`${key}-h-${hi}`}>{renderInline(h, 0, `${key}-h-${hi}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, ri) => (
                  <tr key={`${key}-r-${ri}`}>
                    {r.map((cell, ci) => (
                      <td key={`${key}-c-${ri}-${ci}`}>{renderProse(cell, `${key}-c-${ri}-${ci}`)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
      } else if (bullet) {
        out.push(parseList(bullet, 0, key));
      } else if (QUOTE_RE.test(line)) {
        const qLines: string[] = [];
        while (i < lines.length && QUOTE_RE.test(lines[i])) {
          qLines.push(lines[i++].replace(QUOTE_RE, ''));
        }
        out.push(
          <blockquote key={key}>
            {qLines.map((ql, qi) => (
              <p key={`${key}-q-${qi}`}>{renderProse(ql, `${key}-q-${qi}`)}</p>
            ))}
          </blockquote>,
        );
      } else if (/^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        out.push(<hr key={key} className="my-3 border-[var(--line)]" />);
        i++;
      } else {
        const start = i++;
        if ((line.match(/(?<!\\)\$\$/g)?.length || 0) % 2 === 1) {
          let end = i;
          while (end < lines.length && !FENCE_RE.test(lines[end]) && !/(?<!\\)\$\$/.test(lines[end])) {
            end++;
          }
          if (end < lines.length && !FENCE_RE.test(lines[end])) {
            i = end + 1;
          }
        }
        const paragraph = lines.slice(start, i).join('\n');
        out.push(<p key={key}>{renderProse(paragraph, key)}</p>);
      }
    }
    return out;
  };
  const blocks = useMemo(() => {
    // Never retain callbacks or cross-course citation bindings in the global LRU.
    if (streaming || / p\.\d+\)/.test(prepared)) return parse();
    return markdown.read(`${lang}:${prepared}`, parse);
  }, [prepared, streaming, sourceMap, lang, onOpenPage]);
  return <>{blocks}</>;
});
