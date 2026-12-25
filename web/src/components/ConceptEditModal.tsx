import { useEffect, useState } from 'react';
import { Loader2, Lock, Star, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiPost } from '@/lib/api';
import { useOverlayLayer } from '@/lib/overlayStack';
import type { ConceptSummary, Lang } from '@/lib/types';
import { cn } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { toast } from '@/components/ui/sonner';

export function ConceptEditModal({
  open,
  course,
  concept,
  allConcepts,
  onClose,
  onSaved,
  lang,
}: {
  open: boolean;
  course: string;
  concept: ConceptSummary | null;
  allConcepts: ConceptSummary[];
  onClose: () => void;
  onSaved: () => Promise<void>;
  lang: Lang;
}) {
  const [chapter, setChapter] = useState('');
  const [section, setSection] = useState('');
  const [title, setTitle] = useState('');
  const [stars, setStars] = useState(2);
  const [prereqs, setPrereqs] = useState<number[]>([]);
  const [filter, setFilter] = useState('');
  const [saving, setSaving] = useState(false);
  const { zClass } = useOverlayLayer('concept-edit', 'concept-edit', open && Boolean(concept), onClose);

  useEffect(() => {
    if (open && concept) {
      setChapter(concept.chapter || '');
      setSection(concept.section || concept.chapter || '');
      setTitle(concept.title || '');
      setStars(Math.max(1, Math.min(3, concept.stars || 1)));
      setPrereqs(Array.isArray(concept.prereqs) ? [...concept.prereqs] : []);
      setFilter('');
    }
  }, [open, concept]);

  const handleSave = async () => {
    if (!concept) return;
    const cleanTitle = title.trim();
    if (!cleanTitle || cleanTitle.length > 240) {
      toast.error(lang === 'zh' ? '标题长度须在 1–240 字之间' : 'Title must be 1–240 chars');
      return;
    }
    setSaving(true);
    try {
      await apiPost('concept_edit', {
        course,
        id: concept.id,
        chapter: chapter.trim() || concept.chapter,
        section: section.trim() || chapter.trim() || concept.chapter,
        title: cleanTitle,
        stars,
        prereqs,
      });
      playSound('snap');
      toast.success(
        lang === 'zh' ? '考点已更新并锁定 (locked=1)' : 'Concept updated & locked',
      );
      await onSaved();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const candidates = allConcepts.filter((c) => {
    if (!concept || c.id === concept.id) return false;
    if (!filter.trim()) return true;
    const q = filter.trim().toLowerCase();
    return c.title.toLowerCase().includes(q) || c.chapter.toLowerCase().includes(q);
  });

  return (
    <AnimatePresence>
      {open && concept ? (
        <div className={cn('fixed inset-0 flex items-center justify-center p-4', zClass)}>
          <div className="fixed inset-0 bg-black/45" onClick={onClose} />
          <motion.div
            data-testid="concept-edit-modal"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={{ type: 'spring', stiffness: 380, damping: 32 }}
            className="glass-panel relative z-10 flex max-h-[86vh] w-full max-w-lg flex-col rounded-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Lock className="size-4 text-[var(--accent)]" />
                <h2 className="text-sm font-bold text-[var(--ink)]">
                  {lang === 'zh' ? '手调考点属性并锁定' : 'Edit & Lock Concept'}
                </h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1 text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3.5 text-xs">
              <div className="rounded-xl border border-[var(--accent)]/35 bg-[var(--tint)]/55 px-3 py-2 text-[11px] text-[var(--accent)]">
                {lang === 'zh'
                  ? '保存后将自动设置 locked=1，后续自动分章与 AI 归并不会覆盖你的手动调整。'
                  : 'Saving sets locked=1 so automatic indexing and AI merges never overwrite your edits.'}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-semibold text-[var(--ink)]">{lang === 'zh' ? '章 (chapter)' : 'Chapter'}</span>
                  <input
                    type="text"
                    value={chapter}
                    onChange={(e) => setChapter(e.target.value)}
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-[var(--ink)]">{lang === 'zh' ? '节 (section)' : 'Section'}</span>
                  <input
                    type="text"
                    value={section}
                    onChange={(e) => setSection(e.target.value)}
                    className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-semibold text-[var(--ink)]">{lang === 'zh' ? '考点标题 (1–240 字)' : 'Title'}</span>
                <input
                  type="text"
                  maxLength={240}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
                />
              </label>

              <div className="space-y-1">
                <span className="font-semibold text-[var(--ink)]">{lang === 'zh' ? '考频星级 (1–3)' : 'Importance Stars'}</span>
                <div className="flex items-center gap-2">
                  {[1, 2, 3].map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setStars(s)}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 font-semibold cursor-pointer transition-colors',
                        stars === s
                          ? 'border-[var(--warn)] bg-[var(--warn-tint)] text-[var(--warn)]'
                          : 'border-[var(--line)] bg-[var(--paper)] text-[var(--mute)]',
                      )}
                    >
                      <Star className={cn('size-3.5', stars >= s && 'fill-current')} />
                      <span>{s}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? `直接先修考点 (${prereqs.length})` : `Prerequisites (${prereqs.length})`}
                  </span>
                  <input
                    type="text"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder={lang === 'zh' ? '筛选考点...' : 'Filter...'}
                    className="w-36 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-[11px] text-[var(--ink)]"
                  />
                </div>
                <div className="max-h-40 overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--paper)]/70 p-2 space-y-1">
                  {candidates.length === 0 ? (
                    <div className="py-3 text-center text-[11px] text-[var(--mute)]">
                      {lang === 'zh' ? '无可选先修考点' : 'No other concepts'}
                    </div>
                  ) : (
                    candidates.map((c) => {
                      const checked = prereqs.includes(c.id);
                      return (
                        <label
                          key={c.id}
                          className={cn(
                            'flex items-center gap-2 rounded-lg px-2 py-1.5 cursor-pointer',
                            checked ? 'bg-[var(--tint)]/70 text-[var(--accent)] font-medium' : 'hover:bg-[var(--side)]/70',
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setPrereqs((prev) =>
                                prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id],
                              )
                            }
                          />
                          <span className="truncate">{c.title}</span>
                          <span className="ml-auto shrink-0 text-[10px] text-[var(--mute)]">{c.chapter}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-[var(--line)] px-5 py-3.5">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-[var(--line)] px-4 py-2 text-xs font-medium text-[var(--mute)] cursor-pointer"
              >
                {lang === 'zh' ? '取消' : 'Cancel'}
              </button>
              <button
                type="button"
                data-testid="concept-edit-save-btn"
                disabled={saving}
                onClick={handleSave}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-60"
              >
                {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
                <span>{lang === 'zh' ? '保存并锁定' : 'Save & Lock'}</span>
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}
