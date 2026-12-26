import { useEffect, useMemo, useState } from 'react';
import {
  DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronDown, GripVertical, Lock, Pencil, RefreshCw, Search, Star, Wand2, X } from 'lucide-react';
import { playSound } from '@/lib/prismSound';
import { warmOverlay } from '@/lib/overlayModules';
import type { ConceptSummary, Lang, OutlineResponse, TreeResponse } from '@/lib/types';

type Row = Pick<ConceptSummary, 'id' | 'title' | 'stars' | 'locked'>;
type Chapter = { title: string; sections: Array<{ title: string; concepts: Row[] }> };
type RowProps = {
  selected: number | null;
  onChoose: (id: number) => void;
  onEdit: (item: ConceptSummary) => void;
  lang: Lang;
};

function fallbackTree(concepts: ConceptSummary[]): Chapter[] {
  const grouped = new Map<string, Map<string, ConceptSummary[]>>();
  for (const c of concepts) {
    const chapter = grouped.get(c.chapter) ?? new Map<string, ConceptSummary[]>();
    const name = c.section || c.chapter;
    const rows = chapter.get(name) ?? [];
    rows.push(c);
    chapter.set(name, rows);
    grouped.set(c.chapter, chapter);
  }
  return Array.from(grouped, ([title, groups]) => ({
    title, sections: Array.from(groups, ([title, concepts]) => ({ title, concepts })),
  }));
}

function masteryColor(summary?: ConceptSummary) {
  const level = summary?.mastery_level;
  if (level != null) return level >= 4 ? 'good' : level <= 2 ? 'danger' : 'warn';
  if (summary?.mastery) return summary.mastery >= 3 ? 'good' : 'warn';
  return 'new';
}

function ConceptRow({ selected, item, summary, onChoose, onEdit, lang }: RowProps & {
  item: Row;
  summary?: ConceptSummary;
}) {
  const { attributes, listeners, setActivatorNodeRef, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id });
  const zh = lang === 'zh';
  return (
    <div
      className="study-concept"
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      data-dragging={isDragging}
      data-selected={selected === item.id}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        ref={setActivatorNodeRef}
        aria-label={`${zh ? '调整考点顺序' : 'Reorder'} ${item.title}`}
        className="study-grip"
      >
        <GripVertical size={14} />
      </button>
      <button
        type="button"
        data-testid={`outline-concept-${item.id}`}
        onClick={() => onChoose(item.id)}
        aria-current={item.id === selected ? 'true' : undefined}
        className="study-concept-name"
        title={item.title}
      >
        <i aria-hidden className="study-dot" data-mastery={masteryColor(summary)} />
        <span>{item.title}</span>
        {Boolean(item.locked ?? summary?.locked) && <Lock size={12} aria-label={zh ? '已锁定' : 'Locked'} />}
        {item.stars > 0 && (
          <small aria-label={zh ? `${item.stars} 星` : `${item.stars} stars`}>
            <Star size={12} aria-hidden />{item.stars}
          </small>
        )}
      </button>
      {summary && (
        <button
          type="button"
          className="study-edit"
          data-testid={`edit-concept-${item.id}`}
          onMouseEnter={() => warmOverlay('concept')}
          aria-label={`${zh ? '编辑考点' : 'Edit'} ${item.title}`}
          onClick={() => onEdit(summary)}
        >
          <Pencil size={14} />
        </button>
      )}
    </div>
  );
}

// A stable component boundary keeps the focused row and DnD subscriptions
// intact as a reply, hint, or background refresh updates the lesson.
export function TutorOutline({ course, tree, outline, conceptMap, onIndex, onMerge, onClose, ...rows }: RowProps & {
  course: string;
  tree: TreeResponse | null;
  outline: OutlineResponse | null;
  conceptMap: Map<number, ConceptSummary>;
  onIndex: () => void;
  onMerge: () => void;
  onClose?: () => void;
}) {
  const { lang } = rows;
  const zh = lang === 'zh';
  const [search, setSearch] = useState('');
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [order, setOrder] = useState<Record<string, number[]>>({});
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const chapters = useMemo<Chapter[]>(() => tree?.chapters.length
    ? tree.chapters : fallbackTree(outline?.concepts ?? []), [tree, outline]);

  useEffect(() => {
    try {
      setOrder(JSON.parse(localStorage.getItem(`cc_tree_order_${course}`) || '{}') ?? {});
    } catch {
      setOrder({});
    }
  }, [course]);

  const query = search.trim().toLocaleLowerCase();
  const matches = useMemo(() => {
    if (!query) return chapters;
    return chapters.map(chapter => ({
      ...chapter,
      sections: chapter.sections.map(section => ({
        ...section,
        concepts: section.concepts.filter(row =>
          [chapter.title, section.title, row.title].some(name => name.toLocaleLowerCase().includes(query))),
      })).filter(section => section.concepts.length),
    })).filter(chapter => chapter.sections.length);
  }, [chapters, query]);

  function reorder(key: string, ordered: Row[], { active, over }: DragEndEvent) {
    if (!over || active.id === over.id || query) return;
    const from = ordered.findIndex(item => item.id === active.id);
    const to = ordered.findIndex(item => item.id === over.id);
    if (from === -1 || to === -1) return;
    const updated = { ...order, [key]: arrayMove(ordered, from, to).map(item => item.id) };
    setOrder(updated);
    try {
      localStorage.setItem(`cc_tree_order_${course}`, JSON.stringify(updated));
    } catch { /* The in-memory order remains usable if storage is restricted. */ }
    playSound('pebble');
  }

  function toggle(key: string, title: string) {
    return (
      <button
        type="button"
        className="study-chapter"
        aria-expanded={!closed[key]}
        onClick={() => setClosed(current => ({ ...current, [key]: !current[key] }))}
      >
        <ChevronDown size={15} aria-hidden />
        <span>{title}</span>
      </button>
    );
  }

  return (
    <div className="study-tree" data-filtering={Boolean(query)}>
      <div className="study-tree-head">
        <strong>{zh ? '课程目录' : 'Outline'}</strong>
        <span>{conceptMap.size} {zh ? '个考点' : 'topics'}</span>
        {onClose && (
          <button type="button" className="study-icon" aria-label={zh ? '收起课程目录' : 'Close outline'} onClick={onClose}>
            <X size={17} />
          </button>
        )}
      </div>
      {conceptMap.size > 8 && (
        <label className="study-tree-search">
          <Search size={15} aria-hidden />
          <input
            type="search"
            autoComplete="off"
            aria-label={zh ? '搜索考点' : 'Find a topic'}
            placeholder={zh ? '搜索考点' : 'Find a topic'}
            value={search}
            onChange={event => setSearch(event.target.value)}
          />
        </label>
      )}
      <div className="study-tree-list">
        {!matches.length && <p className="study-caption">{zh ? '没有匹配的考点' : 'No matching topics'}</p>}
        {matches.map(chapter => {
          const single = chapter.sections.length === 1 && chapter.sections[0].title === chapter.title;
          const chapterKey = `chapter:${chapter.title}`;
          return (
            <div key={chapter.title}>
              {toggle(chapterKey, chapter.title)}
              {!closed[chapterKey] && chapter.sections.map(section => {
                const key = `${chapter.title}::${single ? 'default' : section.title}`;
                const sequence = Array.isArray(order[key]) ? order[key] : [];
                const rank = new Map(sequence.map((id, i) => [id, i]));
                const items = sequence.length
                  ? [...section.concepts].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
                  : section.concepts;
                return (
                  <div key={key} className="study-tree-section">
                    {!single && toggle(key, section.title)}
                    {(single || !closed[key]) && (
                      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={event => reorder(key, items, event)}>
                        <SortableContext items={items} strategy={verticalListSortingStrategy}>
                          {items.map(item =>
                            <ConceptRow {...rows} key={item.id} item={item} summary={conceptMap.get(item.id)} />,
                          )}
                        </SortableContext>
                      </DndContext>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      <div className="study-tree-tools">
        <button type="button" className="study-quiet" onClick={onIndex}>
          <RefreshCw size={14} aria-hidden />{zh ? '本地分章' : 'Re-index'}
        </button>
        <button type="button" className="study-quiet" onClick={onMerge}>
          <Wand2 size={14} aria-hidden />{zh ? 'AI 归并' : 'AI merge'}
        </button>
      </div>
    </div>
  );
}
