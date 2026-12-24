import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  ChevronDown,
  ChevronRight,
  GitBranch,
  Loader2,
  Network,
  Star,
} from 'lucide-react';
import { apiPost } from '@/lib/api';
import type { GraphNodeData, GraphResponse, Lang } from '@/lib/types';
import { cn } from '@/lib/utils';
import { toast } from '@/components/ui/sonner';

const STATUS_STYLE: Record<
  GraphNodeData['status'],
  { border: string; bg: string; badge: string; zh: string; en: string }
> = {
  unstarted: {
    border: 'border-[var(--line-strong)]',
    bg: 'bg-[var(--card)]',
    badge: 'bg-[var(--side)] text-[var(--mute)]',
    zh: '未开始',
    en: 'New',
  },
  learning: {
    border: 'border-[var(--accent)]',
    bg: 'bg-[var(--tint)]/45',
    badge: 'bg-[var(--tint)] text-[var(--accent)]',
    zh: '学习中',
    en: 'Learning',
  },
  weak: {
    border: 'border-[var(--danger)]',
    bg: 'bg-[var(--danger-tint)]/55',
    badge: 'bg-[var(--danger-tint)] text-[var(--danger)]',
    zh: '薄弱',
    en: 'Weak',
  },
  mastered: {
    border: 'border-[var(--good)]',
    bg: 'bg-[var(--good-tint)]/55',
    badge: 'bg-[var(--good-tint)] text-[var(--good)]',
    zh: '已掌握',
    en: 'Mastered',
  },
};

type ConceptFlowNode = Node<{ item: GraphNodeData; lang: Lang }, 'concept'>;

function ConceptNodeCard({ data }: NodeProps<ConceptFlowNode>) {
  const { item, lang } = data;
  const st = STATUS_STYLE[item.status] ?? STATUS_STYLE.unstarted;

  return (
    <div
      data-testid={`graph-node-${item.id}`}
      className={cn(
        'w-56 rounded-2xl border-2 px-3.5 py-2.5 shadow-sm transition-transform hover:scale-[1.02] cursor-pointer',
        st.border,
        st.bg,
      )}
    >
      <Handle type="target" position={Position.Top} className="!size-2 !bg-[var(--accent)]" />
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className={cn('rounded-full px-2 py-0.5 font-semibold', st.badge)}>
          {lang === 'zh' ? st.zh : st.en}
        </span>
        <span className="inline-flex items-center gap-1">
          {item.fsrs_due_count > 0 ? (
            <span className="rounded-full bg-[var(--warn)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
              FSRS {item.fsrs_due_count}
            </span>
          ) : null}
          <span className="inline-flex items-center text-[var(--warn)]">
            <Star className="size-3 fill-current mr-0.5" />
            {item.stars}
          </span>
        </span>
      </div>
      <div className="mt-1.5 truncate text-xs font-bold text-[var(--ink)]">{item.title}</div>
      <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--mute)]">
        <span className="truncate max-w-[120px]">{item.chapter}</span>
        <span className="font-mono">
          {item.tutor_completed
            ? '✓ 5/5'
            : item.tutor_step > 0
              ? `Step ${item.tutor_step}/5`
              : '0/5'}
        </span>
      </div>
      <Handle type="source" position={Position.Bottom} className="!size-2 !bg-[var(--accent)]" />
    </div>
  );
}

const NODE_TYPES = { concept: ConceptNodeCard };

interface MindmapTree {
  root: string;
  chapters: Array<{ title: string; items: string[] }>;
}

function unescapeMarkmapText(raw: string): string {
  // Safely unescape backslash-escaped punctuation from server markmap_md as plain text (never HTML).
  return raw.replace(/\\([\\`*_{}[\]()#+\-.!~|=<>])/g, '$1');
}

function parseMarkmapMd(md: string): MindmapTree {
  const lines = String(md || '').split('\n');
  let root = 'Course';
  const chapters: Array<{ title: string; items: string[] }> = [];
  let current: { title: string; items: string[] } | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('### ')) {
      if (!current) {
        current = { title: 'General', items: [] };
        chapters.push(current);
      }
      current.items.push(unescapeMarkmapText(trimmed.slice(4)));
    } else if (trimmed.startsWith('## ')) {
      current = { title: unescapeMarkmapText(trimmed.slice(3)), items: [] };
      chapters.push(current);
    } else if (trimmed.startsWith('# ')) {
      root = unescapeMarkmapText(trimmed.slice(2));
    }
  }
  return { root, chapters };
}

export function GraphView({
  course,
  onSelectConceptForTutor,
  lang,
}: {
  course: string;
  onSelectConceptForTutor: (conceptId: number) => void;
  lang: Lang;
}) {
  const [graph, setGraph] = useState<GraphResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<'dag' | 'mindmap'>('dag');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const loadGraph = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiPost<GraphResponse>('graph', { course });
      setGraph(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [course]);

  useEffect(() => {
    loadGraph();
  }, [loadGraph]);

  // Topological layered layout for React Flow
  const { flowNodes, flowEdges } = useMemo(() => {
    if (!graph) return { flowNodes: [] as ConceptFlowNode[], flowEdges: [] as Edge[] };
    const inDeg = new Map<number, number>();
    const adj = new Map<number, number[]>();
    for (const n of graph.nodes) {
      inDeg.set(n.id, 0);
      adj.set(n.id, []);
    }
    for (const e of graph.edges) {
      adj.get(e.source)?.push(e.target);
      inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
    }
    const level = new Map<number, number>();
    const queue: number[] = [];
    for (const n of graph.nodes) {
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

    const byLevel = new Map<number, GraphNodeData[]>();
    for (const n of graph.nodes) {
      const lv = level.get(n.id) ?? 0;
      const arr = byLevel.get(lv) ?? [];
      arr.push(n);
      byLevel.set(lv, arr);
    }

    const nodes: ConceptFlowNode[] = [];
    for (const [lv, list] of byLevel.entries()) {
      const totalWidth = list.length * 260;
      list.forEach((item, idx) => {
        nodes.push({
          id: String(item.id),
          type: 'concept',
          position: { x: idx * 260 - totalWidth / 2 + 130, y: lv * 145 + 30 },
          data: { item, lang },
        });
      });
    }

    const edges: Edge[] = graph.edges.map((e) => ({
      id: `e-${e.source}-${e.target}`,
      source: String(e.source),
      target: String(e.target),
      animated: true,
      style: { stroke: 'var(--accent)', strokeWidth: 2 },
    }));

    return { flowNodes: nodes, flowEdges: edges };
  }, [graph, lang]);

  const mindmapTree = useMemo(() => parseMarkmapMd(graph?.markmap_md ?? ''), [graph]);

  const findConceptIdByTitle = (title: string): number | null => {
    const match = graph?.nodes.find((n) => n.title === title);
    return match ? match.id : null;
  };

  return (
    <div className="mx-auto max-w-[1380px] px-3 pb-10 pt-20 max-lg:pt-28 sm:px-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          className="inline-flex items-center rounded-2xl border border-[var(--line)] bg-[var(--side)]/70 p-1"
        >
          <button
            type="button"
            role="tab"
            data-testid="graph-tab-dag"
            aria-selected={tab === 'dag'}
            onClick={() => setTab('dag')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs sm:text-sm font-medium cursor-pointer transition-colors',
              tab === 'dag'
                ? 'bg-[var(--card)] text-[var(--accent)] font-semibold shadow-xs'
                : 'text-[var(--mute)] hover:text-[var(--ink)]',
            )}
          >
            <Network className="size-3.5" />
            <span>{lang === 'zh' ? '先修依赖图' : 'Prerequisite Graph'}</span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="graph-tab-mindmap"
            aria-selected={tab === 'mindmap'}
            onClick={() => setTab('mindmap')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs sm:text-sm font-medium cursor-pointer transition-colors',
              tab === 'mindmap'
                ? 'bg-[var(--card)] text-[var(--accent)] font-semibold shadow-xs'
                : 'text-[var(--mute)] hover:text-[var(--ink)]',
            )}
          >
            <GitBranch className="size-3.5" />
            <span>{lang === 'zh' ? '章节思维导图' : 'Chapter Mindmap'}</span>
          </button>
        </div>

        {/* Status Legend */}
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--mute)]">
          {(Object.keys(STATUS_STYLE) as Array<GraphNodeData['status']>).map((k) => (
            <span
              key={k}
              className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium', STATUS_STYLE[k].badge)}
            >
              {lang === 'zh' ? STATUS_STYLE[k].zh : STATUS_STYLE[k].en}
            </span>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="surface-card flex h-[520px] items-center justify-center rounded-2xl text-[var(--mute)]">
          <Loader2 className="size-5 animate-spin mr-2" />
          <span className="text-sm">{lang === 'zh' ? '正在生成知识图谱...' : 'Building graph...'}</span>
        </div>
      ) : tab === 'dag' ? (
        <div
          data-testid="graph-dag-canvas"
          className="surface-card h-[560px] w-full overflow-hidden rounded-2xl"
        >
          <ReactFlow
            nodes={flowNodes}
            edges={flowEdges}
            nodeTypes={NODE_TYPES}
            fitView
            fitViewOptions={{ padding: 0.28 }}
            onNodeClick={(_, node) => {
              const id = Number(node.id);
              if (!Number.isNaN(id)) onSelectConceptForTutor(id);
            }}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={22} size={1} color="var(--line)" />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
      ) : (
        /* Interactive Collapsible Mindmap built from markmap_md (Zero innerHTML, strict CSP safe) */
        <div
          data-testid="graph-mindmap-canvas"
          className="surface-card min-h-[520px] rounded-2xl p-6 overflow-x-auto"
        >
          <div className="flex flex-col lg:flex-row lg:items-center gap-8 min-w-[300px]">
            {/* Root Course Node */}
            <div className="shrink-0 rounded-2xl border-2 border-[var(--accent)] bg-[var(--tint)] px-5 py-3 text-base font-bold text-[var(--accent)] shadow-xs w-fit">
              {mindmapTree.root}
            </div>

            {/* Chapter Branches */}
            <div className="flex-1 space-y-5 border-l-2 border-[var(--line-strong)] pl-6">
              {mindmapTree.chapters.map((ch) => {
                const isCollapsed = Boolean(collapsed[ch.title]);
                return (
                  <div key={ch.title} className="relative space-y-2.5">
                    <div
                      className="absolute -left-6 top-4 h-0.5 w-6 bg-[var(--line-strong)]"
                      aria-hidden="true"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setCollapsed((prev) => ({ ...prev, [ch.title]: !prev[ch.title] }))
                      }
                      className="inline-flex items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3.5 py-2 text-sm font-semibold text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="size-4 text-[var(--mute)]" />
                      ) : (
                        <ChevronDown className="size-4 text-[var(--accent)]" />
                      )}
                      <span>{ch.title}</span>
                      <span className="rounded-full bg-[var(--side)] px-2 py-0.5 font-mono text-[11px] text-[var(--mute)]">
                        {ch.items.length}
                      </span>
                    </button>

                    {!isCollapsed ? (
                      <div className="ml-5 flex flex-wrap gap-2 border-l border-[var(--line)] pl-4">
                        {ch.items.map((title, idx) => {
                          const cid = findConceptIdByTitle(title);
                          const nodeInfo = graph?.nodes.find((n) => n.id === cid);
                          const st = nodeInfo ? STATUS_STYLE[nodeInfo.status] : STATUS_STYLE.unstarted;
                          return (
                            <button
                              key={`${ch.title}-${idx}`}
                              type="button"
                              disabled={cid === null}
                              onClick={() => {
                                if (cid !== null) onSelectConceptForTutor(cid);
                              }}
                              className={cn(
                                'inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium transition-all cursor-pointer hover:scale-[1.02] disabled:cursor-default',
                                st.border,
                                st.bg,
                              )}
                            >
                              <span className="text-[var(--ink)]">{title}</span>
                              {nodeInfo?.fsrs_due_count ? (
                                <span className="rounded-full bg-[var(--warn)] px-1.5 py-0.2 font-mono text-[10px] text-white">
                                  {nodeInfo.fsrs_due_count}
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
