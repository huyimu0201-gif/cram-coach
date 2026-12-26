import { useEffect, useMemo, useState } from 'react';
import { Background, Controls, Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import { ArrowRight, ChevronRight, ChevronDown, Copy, Search, Star } from 'lucide-react';
import { apiPost } from '@/lib/api';
import { warmOverlay } from '@/lib/overlayModules';
import { useWorkspace } from '@/lib/workspaceStore';
import type { GraphNodeData, GraphResponse, Lang, WeakChain } from '@/lib/types';
import { StrictMermaidDiagram } from '@/components/ui/StrictMermaidDiagram';
import { toast } from '@/components/ui/sonner';
import '@/styles/graph.css';

const modes = [
  ['dag', '先修关系', 'Prerequisites'],
  ['paths', '薄弱路径', 'Weak links'],
  ['mindmap', '章节思维导图', 'Chapter map'],
  ['mermaid', 'Mermaid', 'Mermaid'],
] as const;
const labels = {
  unstarted: ['未开始', 'New'], learning: ['学习中', 'Learning'], weak: ['薄弱', 'Weak'], mastered: ['已掌握', 'Mastered'],
};
type FlowNode = Node<{ item: GraphNodeData; zh: boolean }, 'concept'>;
type Open = (id: number) => void;

function ConceptNode({ data }: NodeProps<FlowNode>) {
  const { item, zh } = data;
  return <div data-testid={'graph-node-' + item.id} className="nw-flow-node" data-status={item.status} title={item.title}>
    <Handle type="target" position={Position.Top} />
    <div>
      <span className="nw-state" data-state={item.status}>{labels[item.status]?.[zh ? 0 : 1]}</span>
      {item.fsrs_due_count > 0 && <span>{zh ? '到期 ' : 'Due '}{item.fsrs_due_count}</span>}
      <span><Star fill={item.evergreen ? 'currentColor' : 'none'} /> {item.stars}</span>
    </div>
    <strong>{item.title}</strong>
    <div><small>{item.chapter}</small>
      <span>{item.tutor_completed ? (zh ? '精讲通过' : 'Lesson done') : (zh ? '掌握 ' : 'Mastery ') + item.mastery_level + '/5'}</span>
    </div>
    <Handle type="source" position={Position.Bottom} />
  </div>;
}
const nodeTypes = { concept: ConceptNode };

// Compute levels once. Iterate by cursor rather than shifting an array on every node.
function layout(graph: GraphResponse, zh: boolean) {
  const children = new Map<number, number[]>();
  const incoming = new Map<number, number>();
  for (const node of graph.nodes) {
    children.set(node.id, []);
    incoming.set(node.id, 0);
  }
  for (const edge of graph.edges) {
    children.get(edge.source)?.push(edge.target);
    incoming.set(edge.target, (incoming.get(edge.target) ?? 0) + 1);
  }
  const order = graph.nodes.filter(node => !incoming.get(node.id)).map(node => node.id);
  const ranks = new Map<number, number>();
  for (let i = 0; i < order.length; i++) {
    const source = order[i];
    for (const id of children.get(source) ?? []) {
      ranks.set(id, Math.max(ranks.get(id) ?? 0, (ranks.get(source) ?? 0) + 1));
      incoming.set(id, (incoming.get(id) ?? 1) - 1);
      if (incoming.get(id) === 0) order.push(id);
    }
  }
  const levels = new Map<number, GraphNodeData[]>();
  for (const node of graph.nodes) {
    const rank = ranks.get(node.id) ?? 0;
    if (!levels.has(rank)) levels.set(rank, []);
    levels.get(rank)!.push(node);
  }
  const nodes: FlowNode[] = [];
  let top = 0;
  for (const [, items] of [...levels.entries()].sort(([a], [b]) => a - b)) {
    const columns = graph.edges.length ? items.length : Math.min(items.length, Math.max(2, Math.ceil(Math.sqrt(items.length))));
    items.forEach((item, i) => {
      nodes.push({
        id: String(item.id), type: 'concept', data: { item, zh }, ariaLabel: item.title,
        position: { x: ((i % columns) - (columns - 1) / 2) * 276, y: top + Math.floor(i / columns) * 160 },
      });
    });
    top += Math.ceil(items.length / columns) * 174;
  }
  const edges: Edge[] = graph.edges.map(e => ({
    id: 'e-' + e.source + '-' + e.target, source: String(e.source), target: String(e.target), animated: false, className: 'cc-flow-edge',
  }));
  return { nodes, edges };
}

function MapView({ graph, zh, open }: { graph: GraphResponse; zh: boolean; open: Open }) {
  const { nodes, edges } = useMemo(() => layout(graph, zh), [graph, zh]);
  const [term, setTerm] = useState('');
  const [limit, setLimit] = useState(40);
  const matches = graph.nodes.filter(item => (item.title + ' ' + item.chapter).toLowerCase().includes(term.trim().toLowerCase()));
  return <div className="nw-graph-grid">
    <div data-testid="graph-dag-canvas" className="nw-sheet nw-graph-map" onKeyDown={e => {
      if (!(e.target instanceof Element) || !['Enter', ' '].includes(e.key)) return;
      const node = e.target.closest<HTMLElement>('.react-flow__node');
      if (node?.dataset.id) { e.preventDefault(); open(+node.dataset.id); }
    }}>
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView minZoom={.08} maxZoom={2.5}
        fitViewOptions={{ padding: .22, maxZoom: 1.24 }} onNodeClick={(_, n) => open(Number(n.id))}
        nodesDraggable={false} nodesConnectable={false} deleteKeyCode={null} edgesFocusable={false}
        onNodeMouseEnter={() => warmOverlay('nodeDigest')} onlyRenderVisibleElements={nodes.length > 80}
        proOptions={{ hideAttribution: true }}>
        <Background gap={24} size={1} color="var(--line)" />
        <Controls showInteractive={false} fitViewOptions={{ padding: .22, maxZoom: 1.24 }} />
      </ReactFlow>
    </div>
    <section className="nw-sheet nw-graph-index">
      <label><Search /><input type="search" data-testid="graph-filter" placeholder={zh ? '查找考点或章节' : 'Find topic or chapter'}
        aria-label={zh ? '查找考点或章节' : 'Find topic or chapter'} value={term} onChange={e => { setTerm(e.target.value); setLimit(40); }} /></label>
      <div>
        {matches.slice(0, limit).map(n => <button key={n.id} onClick={() => open(n.id)} data-testid="graph-topic">
          <span><b>{n.title}</b><small>{n.chapter}</small></span>
          <span className="nw-state" data-state={n.status}>{labels[n.status]?.[zh ? 0 : 1]}</span>
        </button>)}
        {!matches.length && <p className="nw-blank">{zh ? '未找到相关考点' : 'No matching topics'}</p>}
        {matches.length > limit && <button className="nw-btn quiet" onClick={() => setLimit(n => n + 40)}>{zh ? '查看更多' : 'More'}</button>}
      </div>
      <p>{zh ? '点击考点看精华，带星标的考点保留长期复习。' : 'Open a topic for its digest. Filled stars mark long-term review.'}</p>
    </section>
  </div>;
}

function WeakPaths({ rows, open, onLearn, zh, archived }: {
  rows: WeakChain[]; open: Open; onLearn: Open; zh: boolean; archived: boolean;
}) {
  const [limit, setLimit] = useState(20);
  return <section className="nw-sheet nw-paths" data-testid="graph-path-list">
    {!rows.length ? <p className="nw-blank">{zh ? '目前没有薄弱路径。练习后会在这里汇总失误与受影响的考点。'
      : 'No weak paths yet. Come back after practice to see mistakes and their effects.'}</p> : <>
      <p>{zh ? '先看影响较多考点的起点。路径中的每个考点都可以打开，同一次失误可能有多项记录，汇总已去重。'
        : 'Start with the most connected weak point. Open any topic in a path. Totals account for overlapping signals.'}</p>
      {rows.slice(0, limit).map(chain => <article key={chain.concept_id} data-testid="weak-path">
        <header><div><h2>{chain.title}</h2><span>
          {zh ? '累计 ' + chain.count + ' 次 · 影响 ' + chain.affected + ' 个考点' : chain.count + ' signals · ' + chain.affected + ' topics affected'}
        </span></div>
        {!archived && <button className="nw-btn" onClick={() => onLearn(chain.concept_id)}>{zh ? '从这里补起' : 'Start here'}<ArrowRight /></button>}</header>
        <ol>{chain.path.map((id, i) =>
          <li key={id}>{i > 0 && <ChevronRight />}<button onClick={() => open(id)}>{chain.titles[i]}</button></li>)}</ol>
        <p>{[
          [zh ? '学情记忆' : 'Memory', chain.memory_count], [zh ? 'T0 红牌' : 'T0 red', chain.t0_red],
          [zh ? '复习红牌' : 'Review red', chain.review_red], [zh ? 'FSRS 遗忘' : 'Lapses', chain.fsrs_lapses],
        ].filter(([, n]) => !!n).map(([label, n]) => label + ' ' + n).join(' · ')}</p>
      </article>)}
      {rows.length > limit && <button className="nw-btn" onClick={() => setLimit(n => n + 20)}>{zh ? '更多路径' : 'More paths'}</button>}
    </>}
  </section>;
}

function Chapters({ graph, course, open, zh }: { graph: GraphResponse; course: string; open: Open; zh: boolean }) {
  const chapters = useMemo(() => {
    const groups = new Map<string, GraphNodeData[]>();
    for (const node of graph.nodes) {
      if (!groups.has(node.chapter)) groups.set(node.chapter, []);
      groups.get(node.chapter)!.push(node);
    }
    return [...groups];
  }, [graph]);
  return <section data-testid="graph-mindmap-canvas" className="nw-sheet nw-chapters">
    <header><h2>{course}</h2>
      <button className="nw-btn" onClick={async () => {
        try { await navigator.clipboard.writeText(graph.markmap_md); toast.success(zh ? '已复制章节 Markdown' : 'Chapter Markdown copied'); }
        catch { toast.error(zh ? '无法写入剪贴板' : 'Clipboard unavailable'); }
      }}><Copy />Markdown</button>
    </header>
    <div>
      {chapters.map(([title, children]) => <details key={title} open>
        <summary><ChevronDown />{title || (zh ? '其他' : 'Other')} <small>{children.length}</small></summary>
        <div>{children.map(n => <button key={n.id} className="nw-state" data-state={n.status} onClick={() => open(n.id)}>
          {n.title}{!!n.fsrs_due_count && ' · ' + n.fsrs_due_count}
        </button>)}</div>
      </details>)}
    </div>
  </section>;
}

export function GraphView({ course, dataVersion = 0, onSelectConceptForTutor, lang, archived }: {
  course: string; dataVersion?: number; onSelectConceptForTutor: Open; lang: Lang; archived: boolean;
}) {
  const ui = useWorkspace();
  const zh = lang === 'zh';
  const [graph, setGraph] = useState<GraphResponse>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [tab, setTab] = useState<typeof modes[number][0]>('dag');
  const open = (conceptId: number) => {
    warmOverlay('nodeDigest');
    const evergreen = !!graph?.nodes.find(n => n.id === conceptId)?.evergreen;
    ui.panel.set({ kind: 'nodeDigest', course, conceptId, evergreen });
  };
  useEffect(() => {
    let current = true;
    const apply = (result: GraphResponse) => { if (current) setGraph(result); };
    setFailed(false);
    apiPost<GraphResponse>('graph', { course }, apply).then(apply).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [course, dataVersion, retry]);
  const total = graph?.nodes.length ?? 0;
  return <div className="nw-page nw-graph" data-testid="graph-view">
    <header className="nw-heading">
      <h1>{zh ? '知识图谱' : 'Knowledge graph'}</h1>
      <div className="nw-segment" role="group" aria-label={zh ? '图谱视图' : 'Graph view'}>
        {modes.map(([id, cn, en]) => <button key={id} aria-pressed={tab === id}
          data-testid={'graph-tab-' + id} onClick={() => setTab(id)}>{zh ? cn : en}
          {id === 'paths' && !!graph?.weak_chains?.length && ' · ' + graph.weak_chains.length}
        </button>)}
      </div>
    </header>
    {failed ? <div className="nw-blank" role="alert">
      <p>{zh ? '图谱暂时无法加载' : 'Could not load graph'}</p>
      <button className="nw-btn" onClick={() => setRetry(n => n + 1)}>{zh ? '重试' : 'Retry'}</button>
    </div> : !graph ? <p role="status" className="nw-loading">{zh ? '读取考点…' : 'Loading…'}</p> :
    !total ? <p className="nw-sheet nw-blank">{zh ? '还没有考点。在分步精讲中完成本地分章后再打开图谱。' : 'No topics. Build an outline in Tutor first.'}</p> : <>
      <div className="nw-graph-stats">
        {(Object.keys(labels) as GraphNodeData['status'][]).map(k => <span key={k} className="nw-state" data-state={k}>
          {labels[k][zh ? 0 : 1]} {graph.nodes.filter(n => n.status === k).length}</span>)}
        <span>{zh ? '到期 ' : 'Due '}{graph.nodes.reduce((sum, node) => sum + node.fsrs_due_count, 0)}</span>
      </div>
      {tab === 'dag' && <MapView graph={graph} zh={zh} open={open} />}
      {tab === 'paths' && <WeakPaths rows={graph.weak_chains ?? []} open={open} zh={zh} archived={archived} onLearn={onSelectConceptForTutor} />}
      {tab === 'mindmap' && <Chapters graph={graph} course={course} open={open} zh={zh} />}
      {tab === 'mermaid' && <div className="nw-sheet nw-mermaid"><StrictMermaidDiagram source={graph.mermaid} onNodeClick={open} lang={lang} /></div>}
    </>}
  </div>;
}
