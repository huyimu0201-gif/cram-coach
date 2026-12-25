import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  Globe,
  History,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Save,
  X,
} from 'lucide-react';
import { apiPost } from '@/lib/api';
import { MEMORY_LAYER_META } from '@/lib/i18n';
import { matchesMemoryFilter } from '@/lib/v5Helpers';
import type {
  Lang,
  MemoryHistoryResponse,
  MemoryItem,
  MemoryLayer,
  MemoryListResponse,
  OutlineResponse,
} from '@/lib/types';
import { cn } from '@/lib/utils';
import { VaulDrawerShell } from '@/components/ui/VaulDrawerShell';
import { playSound } from '@/lib/prismSound';
import { DirectionAwareTabs } from '@/components/ui/MagicPrimitives';
import { toast } from '@/components/ui/sonner';

export function MemoryDrawer({
  open,
  onClose,
  course,
  outline,
  lang,
}: {
  open: boolean;
  onClose: () => void;
  course: string;
  outline: OutlineResponse | null;
  lang: Lang;
}) {
  const [layer, setLayer] = useState<MemoryLayer>('L2');
  const [masteredFilter, setMasteredFilter] = useState<'all' | 'active' | 'mastered'>('all');
  const [conceptFilter, setConceptFilter] = useState<number | ''>('');
  const [kindFilter, setKindFilter] = useState('');
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  // Add form state
  const [newText, setNewText] = useState('');
  const [newConceptId, setNewConceptId] = useState<number | ''>('');
  const [newL3Kind, setNewL3Kind] = useState<'style' | 'analogy'>('style');
  const [l3Ack, setL3Ack] = useState(false);
  const [savingNew, setSavingNew] = useState(false);

  // Inline edit state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const [editL3Ack, setEditL3Ack] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  // History panel state per item
  const [historyOpenId, setHistoryOpenId] = useState<number | null>(null);
  const [historyMap, setHistoryMap] = useState<Record<number, { items: MemoryItem[]; next: number | null; loading: boolean }>>({});

  const conceptTitle = (cid: number | null) => {
    if (cid === null) return null;
    return outline?.concepts.find((c) => c.id === cid)?.title ?? `#${cid}`;
  };

  const fetchMemories = useCallback(
    async (beforeId?: number | null) => {
      if (!course) return;
      setLoading(true);
      try {
        const params: Record<string, unknown> = {
          course,
          layer,
          limit: 50,
          ...(masteredFilter === 'active' ? { mastered: false } : {}),
          ...(masteredFilter === 'mastered' ? { mastered: true } : {}),
          ...(layer !== 'L3' && conceptFilter !== '' ? { concept_id: conceptFilter } : {}),
          ...(kindFilter.trim() ? { kind: kindFilter.trim() } : {}),
          ...(beforeId ? { before_id: beforeId } : {}),
        };
        const res = await apiPost<MemoryListResponse>('memory_list', params);
        setItems((prev) => (beforeId ? [...prev, ...(res.items ?? [])] : res.items ?? []));
        setNextCursor(res.next_before_id ?? null);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [course, layer, masteredFilter, conceptFilter, kindFilter],
  );

  useEffect(() => {
    if (open) {
      setEditingId(null);
      setHistoryOpenId(null);
      setL3Ack(false);
      fetchMemories(null);
    }
  }, [open, layer, masteredFilter, fetchMemories]);

  const handleCreate = async () => {
    const clean = newText.trim();
    if (!clean) return;
    if (layer === 'L3' && !l3Ack) {
      toast.warning(
        lang === 'zh'
          ? '请先确认 L3 偏好将对所有课程可见'
          : 'Please acknowledge L3 preferences are visible across all courses',
      );
      return;
    }
    setSavingNew(true);
    try {
      const payload: Record<string, unknown> = {
        course,
        layer,
        text: clean,
        ...(layer === 'L3' ? { kind: newL3Kind } : {}),
        ...(layer !== 'L3' && newConceptId !== '' ? { concept_id: newConceptId } : {}),
      };
      await apiPost<MemoryItem>('memory_save', payload);
      setNewText('');
      setNewConceptId('');
      setL3Ack(false);
      playSound('snap');
      toast.success(lang === 'zh' ? '已保存至记忆档案' : 'Memory saved');
      await fetchMemories(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingNew(false);
    }
  };

  const handleSaveEdit = async (item: MemoryItem) => {
    const clean = editText.trim();
    if (!clean) return;
    if (item.layer === 'L3' && !editL3Ack) {
      toast.warning(
        lang === 'zh' ? '请确认修改后的 L3 偏好对所有课程可见' : 'Please confirm global L3 visibility',
      );
      return;
    }
    setSavingEdit(true);
    try {
      const updated = await apiPost<MemoryItem>('memory_save', {
        course,
        id: item.id,
        text: clean,
        revision: item.revision,
      });
      setItems((prev) => prev.map((x) => (x.id === item.id ? updated : x)));
      setEditingId(null);
      setEditL3Ack(false);
      playSound('snap');
      toast.success(lang === 'zh' ? '已更新记忆条目' : 'Memory updated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleMaster = async (item: MemoryItem) => {
    try {
      const updated = await apiPost<MemoryItem>('memory_master', {
        course,
        id: item.id,
        mastered: !item.mastered,
      });
      // P2-04: Evict immediately if item no longer satisfies active/mastered filter,
      // and refresh history panel if it is currently open.
      setItems((prev) =>
        matchesMemoryFilter(updated, masteredFilter)
          ? prev.map((x) => (x.id === item.id ? updated : x))
          : prev.filter((x) => x.id !== item.id),
      );
      if (historyOpenId === item.id) {
        loadHistory(item.id, null);
      }
      playSound(updated.mastered ? 'crystal' : 'pebble');
      toast.success(
        updated.mastered
          ? lang === 'zh' ? '已标记攻克（退出提示上下文）' : 'Marked mastered'
          : lang === 'zh' ? '已恢复至活跃弱点' : 'Restored to active',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const loadHistory = async (itemId: number, beforeRevision?: number | null) => {
    setHistoryMap((prev) => ({
      ...prev,
      [itemId]: { items: prev[itemId]?.items ?? [], next: prev[itemId]?.next ?? null, loading: true },
    }));
    try {
      const res = await apiPost<MemoryHistoryResponse>('memory_history', {
        course,
        id: itemId,
        limit: 20,
        ...(beforeRevision ? { before_revision: beforeRevision } : {}),
      });
      setHistoryMap((prev) => ({
        ...prev,
        [itemId]: {
          items: beforeRevision ? [...(prev[itemId]?.items ?? []), ...(res.items ?? [])] : res.items ?? [],
          next: res.next_before_revision ?? null,
          loading: false,
        },
      }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      setHistoryMap((prev) => ({
        ...prev,
        [itemId]: { items: prev[itemId]?.items ?? [], next: null, loading: false },
      }));
    }
  };

  const toggleHistory = (itemId: number) => {
    if (historyOpenId === itemId) {
      setHistoryOpenId(null);
      return;
    }
    setHistoryOpenId(itemId);
    loadHistory(itemId, null);
  };

  return (
    <VaulDrawerShell
      open={open}
      onClose={onClose}
      overlayId="memory-drawer"
      testId="memory-drawer"
      maxWidthClass="max-w-2xl"
      panelClassName="pt-20 sm:pt-24"
    >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Brain className="size-4 text-[var(--accent)]" />
                <div>
                  <h2 className="text-base font-bold text-[var(--ink)]">
                    {lang === 'zh' ? '三层分域学情记忆档案' : '3-Layer Learning Memory'}
                  </h2>
                  <div className="text-[11px] text-[var(--mute)]">
                    {lang === 'zh'
                      ? `当前课程：${course} · L1/L2 严格本课隔离 · L3 显式跨课共享`
                      : `Course: ${course} · L1/L2 isolated · L3 shared globally`}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={lang === 'zh' ? '关闭记忆档案' : 'Close memory drawer'}
                className="rounded-lg p-1.5 text-[var(--mute)] hover:bg-[var(--side)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Layer Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--side)]/45 px-5 py-2.5">
              <DirectionAwareTabs
                layoutGroupId="memory-layer-tabs"
                value={layer}
                onValueChange={setLayer}
                tabs={(['L1', 'L2', 'L3'] as MemoryLayer[]).map((l) => ({
                  id: l,
                  label: lang === 'zh' ? MEMORY_LAYER_META[l].zh : MEMORY_LAYER_META[l].en,
                  icon: l === 'L3' ? <Globe className="size-3" /> : <Lock className="size-3" />,
                  testId: `memory-tab-${l}`,
                }))}
              />

              <div className="flex flex-wrap items-center gap-1.5">
                {layer !== 'L3' && (outline?.concepts.length ?? 0) > 0 ? (
                  <select
                    aria-label={lang === 'zh' ? '按考点筛选' : 'Filter by concept'}
                    value={conceptFilter}
                    onChange={(e) => setConceptFilter(e.target.value ? Number(e.target.value) : '')}
                    className="max-w-[140px] rounded-xl border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11px] text-[var(--ink)]"
                  >
                    <option value="">{lang === 'zh' ? '全部考点' : 'All concepts'}</option>
                    {outline?.concepts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                ) : null}
                <input
                  type="text"
                  value={kindFilter}
                  onChange={(e) => setKindFilter(e.target.value)}
                  placeholder={lang === 'zh' ? '分类 kind...' : 'kind...'}
                  className="w-24 rounded-xl border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[11px] text-[var(--ink)]"
                />
                <select
                  aria-label={lang === 'zh' ? '状态筛选' : 'Filter status'}
                  value={masteredFilter}
                  onChange={(e) => setMasteredFilter(e.target.value as 'all' | 'active' | 'mastered')}
                  className="rounded-xl border border-[var(--line)] bg-[var(--card)] px-2.5 py-1 text-xs text-[var(--ink)]"
                >
                  <option value="all">{lang === 'zh' ? '全部状态' : 'All'}</option>
                  <option value="active">{lang === 'zh' ? '活跃中' : 'Active'}</option>
                  <option value="mastered">{lang === 'zh' ? '已攻克' : 'Mastered'}</option>
                </select>
              </div>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              {/* Scope Explanation & L3 Visibility Warning */}
              {layer === 'L3' ? (
                <div
                  data-testid="memory-l3-warning"
                  className="rounded-2xl border border-[var(--warn)]/50 bg-[var(--warn-tint)]/75 p-3.5 flex items-start gap-2.5 text-[var(--warn)]"
                >
                  <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-bold">
                      {lang === 'zh' ? '全局共享作用域：该偏好对所有课程可见' : 'Global Scope: Visible to ALL Courses'}
                    </div>
                    <p className="text-[11px] text-[var(--ink)]/85">
                      {lang === 'zh'
                        ? 'L3 仅保存你主动填写的讲解风格（style）或类比偏好（analogy）。切勿在此处写入单科题目或隐私内容。'
                        : 'L3 stores only explicit explanation style or analogy preferences shared across all courses.'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)]/70 px-3.5 py-2 flex items-center gap-2 text-[11px] text-[var(--mute)]">
                  <Lock className="size-3.5 text-[var(--accent)] shrink-0" />
                  <span>
                    {layer === 'L1'
                      ? lang === 'zh'
                        ? `本课隔离 · 记录「${course}」的复习、作答与导师互动证据轨迹。`
                        : `Course-isolated trace of reviews, attempts, and tutor events for ${course}.`
                      : lang === 'zh'
                        ? `本课隔离 · 按考点与错因自动聚合「${course}」的活跃弱点（已攻克条目退出提示上下文）。`
                        : `Course-isolated aggregated weaknesses for ${course}.`}
                  </span>
                </div>
              )}

              {/* Add New Memory Form */}
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--ink)] flex items-center gap-1.5">
                    <Plus className="size-3.5 text-[var(--accent)]" />
                    <span>
                      {layer === 'L3'
                        ? lang === 'zh' ? '新增跨课共享偏好 (L3)' : 'Add Global Preference (L3)'
                        : lang === 'zh' ? `新增 ${layer} 记忆条目` : `Add ${layer} Entry`}
                    </span>
                  </span>
                  {layer === 'L3' ? (
                    <select
                      value={newL3Kind}
                      onChange={(e) => setNewL3Kind(e.target.value as 'style' | 'analogy')}
                      className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-[11px] text-[var(--ink)]"
                    >
                      <option value="style">{lang === 'zh' ? '讲解风格 (style)' : 'Style'}</option>
                      <option value="analogy">{lang === 'zh' ? '类比偏好 (analogy)' : 'Analogy'}</option>
                    </select>
                  ) : (
                    <select
                      value={newConceptId === '' ? '' : String(newConceptId)}
                      onChange={(e) => setNewConceptId(e.target.value ? Number(e.target.value) : '')}
                      className="max-w-[180px] rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-[11px] text-[var(--ink)]"
                    >
                      <option value="">{lang === 'zh' ? '关联考点（可选）' : 'Concept (optional)'}</option>
                      {(outline?.concepts ?? []).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <textarea
                  data-testid="memory-new-input"
                  rows={2}
                  maxLength={2000}
                  value={newText}
                  onChange={(e) => setNewText(e.target.value)}
                  placeholder={
                    layer === 'L3'
                      ? lang === 'zh'
                        ? '例：先给简短的几何直觉，再列公式并标注单位'
                        : 'e.g., Give geometric intuition before formulas'
                      : lang === 'zh'
                        ? '记录一条本课的学习线索或易错提醒...'
                        : 'Add a course-local note or weakness...'
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                />

                {layer === 'L3' ? (
                  <label className="flex items-center gap-2 text-[11px] font-medium text-[var(--warn)] cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="memory-l3-ack"
                      checked={l3Ack}
                      onChange={(e) => setL3Ack(e.target.checked)}
                    />
                    <span>
                      {lang === 'zh'
                        ? '我已知晓：该偏好对所有课程可见（跨课共享）'
                        : 'I understand: this preference is visible to ALL courses'}
                    </span>
                  </label>
                ) : null}

                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid="memory-save-btn"
                    disabled={savingNew || !newText.trim() || (layer === 'L3' && !l3Ack)}
                    onClick={handleCreate}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-3.5 py-1.5 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-50"
                  >
                    {savingNew ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
                    <span>{lang === 'zh' ? '写入档案' : 'Save Memory'}</span>
                  </button>
                </div>
              </div>

              {/* Memory Items List */}
              {loading && items.length === 0 ? (
                <div className="flex items-center justify-center py-12 text-[var(--mute)]">
                  <Loader2 className="size-5 animate-spin mr-2" />
                  <span>{lang === 'zh' ? '读取记忆档案...' : 'Loading...'}</span>
                </div>
              ) : items.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--line)] p-8 text-center text-[var(--mute)]">
                  {lang === 'zh' ? `当前 ${layer} 层暂无记忆条目` : `No entries in ${layer}`}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {items.map((item) => {
                    const isEditing = editingId === item.id;
                    const hist = historyMap[item.id];
                    const histOpen = historyOpenId === item.id;
                    const cTitle = conceptTitle(item.concept_id);

                    return (
                      <div
                        key={item.id}
                        data-testid={`memory-item-${item.id}`}
                        className={cn(
                          'rounded-2xl border p-3.5 space-y-2 transition-colors',
                          item.mastered
                            ? 'border-[var(--good)]/35 bg-[var(--good-tint)]/25 opacity-85'
                            : item.layer === 'L3'
                              ? 'border-[var(--warn)]/40 bg-[var(--card)]'
                              : 'border-[var(--line)] bg-[var(--card)]',
                        )}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={cn(
                                'rounded-full px-2 py-0.5 font-mono font-semibold',
                                item.layer === 'L3'
                                  ? 'bg-[var(--warn-tint)] text-[var(--warn)]'
                                  : 'bg-[var(--tint)] text-[var(--accent)]',
                              )}
                            >
                              {item.layer} · {item.kind}
                            </span>
                            {item.layer === 'L2' ? (
                              <span className="rounded-full bg-[var(--danger-tint)] px-2 py-0.5 font-mono font-semibold text-[var(--danger)]">
                                ×{item.count}
                              </span>
                            ) : null}
                            {cTitle ? (
                              <span className="rounded-full bg-[var(--side)] px-2 py-0.5 text-[var(--ink)]">
                                {cTitle}
                              </span>
                            ) : null}
                            <span className="font-mono text-[10px] text-[var(--mute)]">
                              rev {item.revision}
                            </span>
                          </div>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleToggleMaster(item)}
                              title={
                                item.mastered
                                  ? lang === 'zh' ? '恢复活跃' : 'Restore'
                                  : lang === 'zh' ? '标记已攻克' : 'Mark mastered'
                              }
                              className={cn(
                                'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold cursor-pointer',
                                item.mastered
                                  ? 'border-[var(--good)]/40 bg-[var(--good-tint)] text-[var(--good)]'
                                  : 'border-[var(--line)] bg-[var(--paper)] text-[var(--mute)] hover:text-[var(--good)]',
                              )}
                            >
                              {item.mastered ? <RotateCcw className="size-3" /> : <CheckCircle2 className="size-3" />}
                              <span>{item.mastered ? (lang === 'zh' ? '恢复' : 'Restore') : lang === 'zh' ? '已攻克' : 'Master'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(item.id);
                                setEditText(item.text);
                                setEditL3Ack(false);
                              }}
                              aria-label={lang === 'zh' ? '编辑记忆' : 'Edit'}
                              className="rounded-lg border border-[var(--line)] bg-[var(--paper)] p-1 text-[var(--mute)] hover:text-[var(--accent)] cursor-pointer"
                            >
                              <Edit3 className="size-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleHistory(item.id)}
                              aria-label={lang === 'zh' ? '查看版本历史' : 'History'}
                              className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-1.5 py-1 text-[10px] text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              <History className="size-3" />
                              {histOpen ? <ChevronUp className="size-2.5" /> : <ChevronDown className="size-2.5" />}
                            </button>
                          </div>
                        </div>

                        {isEditing ? (
                          <div className="space-y-2 pt-1">
                            <textarea
                              rows={2}
                              maxLength={2000}
                              value={editText}
                              onChange={(e) => setEditText(e.target.value)}
                              className="w-full rounded-xl border border-[var(--accent)] bg-[var(--paper)] p-2 text-xs text-[var(--ink)]"
                            />
                            {item.layer === 'L3' ? (
                              <label className="flex items-center gap-1.5 text-[11px] text-[var(--warn)] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={editL3Ack}
                                  onChange={(e) => setEditL3Ack(e.target.checked)}
                                />
                                <span>{lang === 'zh' ? '确认修改对所有课程可见' : 'Confirm global visibility'}</span>
                              </label>
                            ) : null}
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditingId(null)}
                                className="rounded-lg border border-[var(--line)] px-2.5 py-1 text-[11px] text-[var(--mute)] cursor-pointer"
                              >
                                {lang === 'zh' ? '取消' : 'Cancel'}
                              </button>
                              <button
                                type="button"
                                disabled={savingEdit || (item.layer === 'L3' && !editL3Ack)}
                                onClick={() => handleSaveEdit(item)}
                                className="rounded-lg bg-[var(--solid)] px-3 py-1 text-[11px] font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-50"
                              >
                                {lang === 'zh' ? '保存' : 'Save'}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="whitespace-pre-wrap text-xs leading-relaxed text-[var(--ink)]">
                            {item.text}
                          </div>
                        )}

                        <div className="text-[10px] font-mono text-[var(--mute)]">
                          {item.updated_at} UTC
                        </div>

                        {histOpen ? (
                          <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)]/75 p-2.5 space-y-1.5">
                            <div className="text-[10px] font-semibold text-[var(--mute)]">
                              {lang === 'zh' ? '版本修订历史 (memory_history)' : 'Revision History'}
                            </div>
                            {hist?.loading && hist.items.length === 0 ? (
                              <Loader2 className="size-3.5 animate-spin text-[var(--mute)]" />
                            ) : (hist?.items ?? []).length === 0 ? (
                              <div className="text-[10px] text-[var(--mute)]">
                                {lang === 'zh' ? '暂无更早版本' : 'No earlier revisions'}
                              </div>
                            ) : (
                              <>
                                {hist!.items.map((h) => (
                                  <div
                                    key={`${h.id}-${h.revision}`}
                                    className="rounded-lg border border-[var(--line)]/70 bg-[var(--card)] px-2.5 py-1.5 text-[11px] space-y-0.5"
                                  >
                                    <div className="flex justify-between font-mono text-[10px] text-[var(--mute)]">
                                      <span>rev {h.revision} · {h.mastered ? 'mastered' : 'active'}</span>
                                      <span>{h.updated_at}</span>
                                    </div>
                                    <div className="text-[var(--ink)]">{h.text}</div>
                                  </div>
                                ))}
                                {hist?.next ? (
                                  <button
                                    type="button"
                                    onClick={() => loadHistory(item.id, hist.next)}
                                    className="text-[10px] font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                                  >
                                    {lang === 'zh' ? '加载更早版本...' : 'Load older revisions...'}
                                  </button>
                                ) : null}
                              </>
                            )}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}

                  {nextCursor !== null ? (
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => fetchMemories(nextCursor)}
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--card)] py-2 text-xs font-semibold text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
                    >
                      {loading ? <Loader2 className="inline size-3.5 animate-spin mr-1" /> : null}
                      {lang === 'zh' ? '加载更多' : 'Load More'}
                    </button>
                  ) : null}
                </div>
              )}
            </div>
    </VaulDrawerShell>
  );
}
