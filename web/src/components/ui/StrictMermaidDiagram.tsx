import { useId, useMemo, useState } from 'react';
import { Code2, Eye } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Lang } from '@/lib/types';

/* Strictly CSP-compliant, pure-React SVG renderer for server-generated Mermaid flowcharts.
 * Security rules:
 * - Accepts ONLY `flowchart TD|TB|LR|RL`, quoted node declarations `id["label"]`, and `a --> b` edges.
 * - Ignores directives (`%%{...}`), `click`, `href`, `style`, `classDef`, and raw HTML tags.
 * - Decodes Mermaid `#quot;` and `#NN;` entities into plain text rendered inside SVG <text>.
 * - Zero innerHTML, zero dangerouslySetInnerHTML, zero runtime <style> injection.
 */

interface ParsedNode {
  id: string;
  label: string;
  conceptId: number | null;
}

interface ParsedEdge {
  source: string;
  target: string;
  label?: string;
}

interface ParsedGraph {
  direction: 'TD' | 'LR';
  nodes: ParsedNode[];
  edges: ParsedEdge[];
}

/**
 * P2-01: Decode Mermaid numeric/quote entities WITHOUT stripping `<...>` substrings,
 * so math comparisons like `a < b > c` stay intact. Output is rendered strictly as
 * React SVG `<text>` children (never HTML), so `<` and `>` remain safe.
 */
export function decodeMermaidEntities(raw: string): string {
  return raw
    .replace(/#quot;/g, '"')
    .replace(/#(\d{1,5});/g, (_, dec) => {
      const code = Number(dec);
      if (!Number.isFinite(code) || code < 32 || code > 0x10ffff) return '';
      return String.fromCodePoint(code);
    })
    .trim();
}

function parseStrictFlowchart(source: string): ParsedGraph | null {
  const lines = String(source || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const headerMatch = /^(?:flowchart|graph)\s+(TD|TB|LR|RL)\s*$/i.exec(lines[0]);
  if (!headerMatch) return null;

  const dirRaw = headerMatch[1].toUpperCase();
  const direction: 'TD' | 'LR' = dirRaw === 'LR' || dirRaw === 'RL' ? 'LR' : 'TD';

  const nodeMap = new Map<string, ParsedNode>();
  const edges: ParsedEdge[] = [];

  const upsertNode = (id: string, rawLabel?: string) => {
    const cleanId = id.trim();
    if (!/^[A-Za-z_][\w-]{0,63}$/.test(cleanId)) return;
    const conceptMatch = /^n(\d+)$/.exec(cleanId);
    const conceptId = conceptMatch ? Number(conceptMatch[1]) : null;
    const existing = nodeMap.get(cleanId);
    const decoded = rawLabel !== undefined ? decodeMermaidEntities(rawLabel) : undefined;
    if (existing) {
      if (decoded && existing.label === cleanId) existing.label = decoded;
    } else {
      nodeMap.set(cleanId, {
        id: cleanId,
        label: decoded || cleanId,
        conceptId,
      });
    }
  };

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    // Reject directives, comments, clicks, styles, or links
    if (
      line.startsWith('%%') ||
      /^(?:click|style|classDef|class|linkStyle|subgraph|end|href)\b/i.test(line)
    ) {
      continue;
    }

    // Edge with optional label: a -->|label| b  or  a --> b
    const edgeMatch = /^([A-Za-z_][\w-]{0,63})\s*-->(?:\|([^|]{0,80})\|)?\s*([A-Za-z_][\w-]{0,63})$/.exec(
      line,
    );
    if (edgeMatch) {
      upsertNode(edgeMatch[1]);
      upsertNode(edgeMatch[3]);
      edges.push({
        source: edgeMatch[1],
        target: edgeMatch[3],
        label: edgeMatch[2] ? decodeMermaidEntities(edgeMatch[2]) : undefined,
      });
      continue;
    }

    // Node declaration: n1["Label"] or n1("Label")
    const nodeMatch = /^([A-Za-z_][\w-]{0,63})\s*[\[(]\s*"([^"]*)"\s*[\])]$/.exec(line);
    if (nodeMatch) {
      upsertNode(nodeMatch[1], nodeMatch[2]);
    }
  }

  const nodes = Array.from(nodeMap.values());
  if (nodes.length === 0) return null;
  return { direction, nodes, edges };
}

function wrapLabel(text: string, maxChars = 14): string[] {
  const s = text.trim();
  if (s.length <= maxChars) return [s];
  const lines: string[] = [];
  let cursor = 0;
  while (cursor < s.length && lines.length < 2) {
    lines.push(s.slice(cursor, cursor + maxChars));
    cursor += maxChars;
  }
  if (cursor < s.length) {
    lines[1] = `${lines[1].slice(0, maxChars - 1)}…`;
  }
  return lines;
}

export function StrictMermaidDiagram({
  source,
  onNodeClick,
  lang = 'zh',
  className,
}: {
  source: string;
  onNodeClick?: (conceptId: number) => void;
  lang?: Lang;
  className?: string;
}) {
  const markerId = useId().replace(/:/g, '');
  const [showRaw, setShowRaw] = useState(false);

  const layout = useMemo(() => {
    const parsed = parseStrictFlowchart(source);
    if (!parsed) return null;

    const inDeg = new Map<string, number>();
    const adj = new Map<string, string[]>();
    for (const n of parsed.nodes) {
      inDeg.set(n.id, 0);
      adj.set(n.id, []);
    }
    for (const e of parsed.edges) {
      adj.get(e.source)?.push(e.target);
      inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
    }

    const level = new Map<string, number>();
    const queue: string[] = [];
    for (const n of parsed.nodes) {
      if ((inDeg.get(n.id) ?? 0) === 0) {
        queue.push(n.id);
        level.set(n.id, 0);
      }
    }
    while (queue.length > 0) {
      const u = queue.shift()!;
      const lu = level.get(u) ?? 0;
      for (const v of adj.get(u) ?? []) {
        level.set(v, Math.max(level.get(v) ?? 0, lu + 1));
        const nextDeg = (inDeg.get(v) ?? 1) - 1;
        inDeg.set(v, nextDeg);
        if (nextDeg === 0) queue.push(v);
      }
    }

    const byLevel = new Map<number, ParsedNode[]>();
    for (const n of parsed.nodes) {
      const lv = level.get(n.id) ?? 0;
      const arr = byLevel.get(lv) ?? [];
      arr.push(n);
      byLevel.set(lv, arr);
    }

    const nodeW = 168;
    const nodeH = 52;
    const gapX = 34;
    const gapY = 58;
    const pad = 28;

    const positions = new Map<string, { x: number; y: number; node: ParsedNode }>();
    const maxCols = Math.max(1, ...Array.from(byLevel.values()).map((a) => a.length));
    const maxLevels = Math.max(1, byLevel.size);

    const width =
      parsed.direction === 'LR'
        ? maxLevels * nodeW + (maxLevels - 1) * gapY + pad * 2
        : maxCols * nodeW + (maxCols - 1) * gapX + pad * 2;
    const height =
      parsed.direction === 'LR'
        ? maxCols * nodeH + (maxCols - 1) * gapX + pad * 2
        : maxLevels * nodeH + (maxLevels - 1) * gapY + pad * 2;

    for (const [lv, list] of byLevel.entries()) {
      const rowSpan =
        parsed.direction === 'LR'
          ? list.length * nodeH + (list.length - 1) * gapX
          : list.length * nodeW + (list.length - 1) * gapX;
      list.forEach((node, idx) => {
        if (parsed.direction === 'LR') {
          const yOffset = (height - rowSpan) / 2;
          positions.set(node.id, {
            x: pad + lv * (nodeW + gapY),
            y: yOffset + idx * (nodeH + gapX),
            node,
          });
        } else {
          const xOffset = (width - rowSpan) / 2;
          positions.set(node.id, {
            x: xOffset + idx * (nodeW + gapX),
            y: pad + lv * (nodeH + gapY),
            node,
          });
        }
      });
    }

    return { parsed, positions, width, height, nodeW, nodeH };
  }, [source]);

  if (!layout) {
    return (
      <div className={cn('rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 text-xs text-[var(--mute)]', className)}>
        <div className="mb-1 font-semibold text-[var(--warn)]">
          {lang === 'zh' ? '严格 Mermaid 安全校验：仅渲染服务端 flowchart 源码' : 'Strict Mermaid: only valid server flowchart syntax is rendered'}
        </div>
        <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-[11px]">{source}</pre>
      </div>
    );
  }

  return (
    <div
      data-testid="strict-mermaid-diagram"
      className={cn('rounded-2xl border border-[var(--line)] bg-[var(--paper)]/70 p-3 space-y-2', className)}
    >
      <div className="flex items-center justify-between text-[11px] text-[var(--mute)]">
        <span className="font-semibold text-[var(--accent)]">
          {lang === 'zh' ? '先修关系图 · Strict Mermaid' : 'Relationship Diagram · Strict Mermaid'}
        </span>
        <button
          type="button"
          onClick={() => setShowRaw((v) => !v)}
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--card)] px-2 py-0.5 hover:text-[var(--ink)] cursor-pointer"
        >
          {showRaw ? <Eye className="size-3" /> : <Code2 className="size-3" />}
          <span>{showRaw ? (lang === 'zh' ? '图形视图' : 'Diagram') : lang === 'zh' ? '源码' : 'Source'}</span>
        </button>
      </div>

      {showRaw ? (
        <pre className="max-h-56 overflow-auto rounded-xl border border-[var(--line)] bg-[var(--side)] p-3 font-mono text-[11px] text-[var(--ink)]">
          {source}
        </pre>
      ) : (
        <div className="overflow-x-auto">
          <svg
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            className="mx-auto block h-auto max-w-full"
            role="img"
            aria-label={lang === 'zh' ? '考点关系流程图' : 'Concept relationship flowchart'}
          >
            <defs>
              <marker
                id={`mm-arrow-${markerId}`}
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" className="cc-mermaid-arrow" />
              </marker>
            </defs>

            {/* Edges */}
            {layout.parsed.edges.map((e, idx) => {
              const s = layout.positions.get(e.source);
              const t = layout.positions.get(e.target);
              if (!s || !t) return null;
              const isLR = layout.parsed.direction === 'LR';
              const x1 = isLR ? s.x + layout.nodeW : s.x + layout.nodeW / 2;
              const y1 = isLR ? s.y + layout.nodeH / 2 : s.y + layout.nodeH;
              const x2 = isLR ? t.x : t.x + layout.nodeW / 2;
              const y2 = isLR ? t.y + layout.nodeH / 2 : t.y;
              const d = isLR
                ? `M ${x1} ${y1} C ${(x1 + x2) / 2} ${y1}, ${(x1 + x2) / 2} ${y2}, ${x2} ${y2}`
                : `M ${x1} ${y1} C ${x1} ${(y1 + y2) / 2}, ${x2} ${(y1 + y2) / 2}, ${x2} ${y2}`;
              return (
                <g key={`edge-${idx}`}>
                  <path
                    d={d}
                    className="cc-mermaid-edge"
                    markerEnd={`url(#mm-arrow-${markerId})`}
                  />
                  {e.label ? (
                    <text
                      x={(x1 + x2) / 2}
                      y={(y1 + y2) / 2 - 4}
                      textAnchor="middle"
                      className="cc-mermaid-edge-label"
                    >
                      {e.label}
                    </text>
                  ) : null}
                </g>
              );
            })}

            {/* Nodes */}
            {Array.from(layout.positions.values()).map(({ x, y, node }) => {
              const lines = wrapLabel(node.label, 12);
              const clickable = Boolean(onNodeClick && node.conceptId !== null);
              return (
                <g
                  key={node.id}
                  transform={`translate(${x}, ${y})`}
                  className={clickable ? 'cc-mermaid-node-group' : undefined}
                  onClick={() => {
                    if (clickable && node.conceptId !== null) onNodeClick?.(node.conceptId);
                  }}
                >
                  <rect
                    width={layout.nodeW}
                    height={layout.nodeH}
                    rx={12}
                    className="cc-mermaid-node"
                  />
                  {lines.length === 1 ? (
                    <text
                      x={layout.nodeW / 2}
                      y={layout.nodeH / 2 + 4}
                      textAnchor="middle"
                      className="cc-mermaid-label"
                    >
                      {lines[0]}
                    </text>
                  ) : (
                    <>
                      <text
                        x={layout.nodeW / 2}
                        y={layout.nodeH / 2 - 4}
                        textAnchor="middle"
                        className="cc-mermaid-label"
                      >
                        {lines[0]}
                      </text>
                      <text
                        x={layout.nodeW / 2}
                        y={layout.nodeH / 2 + 12}
                        textAnchor="middle"
                        className="cc-mermaid-label"
                      >
                        {lines[1]}
                      </text>
                    </>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}
