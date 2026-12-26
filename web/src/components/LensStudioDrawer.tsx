import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Edit3,
  Loader2,
  Lock,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiPost, studyApi } from '@/lib/api';
import { getLensAsset } from '@/lib/assets';
import { friendlyError } from '@/lib/friendlyErrors';
import { LENS_CONTEXT_LABELS } from '@/lib/i18n';
import type { Lang, LensBundle, LensContext, LensMeta } from '@/lib/types';
import { cn } from '@/lib/utils';
import { playSound } from '@/lib/prismSound';
import { VaulDrawerShell } from '@/components/ui/VaulDrawerShell';
import { OpticalBadge } from '@/components/ui/OpticalBadge';
import { toast } from '@/components/ui/sonner';

const ALL_CONTEXTS: LensContext[] = [
  'tutor_followup',
  'little_ask',
  'concept',
  'question',
  'mistake',
  'dashboard',
];

export interface LensStudioDrawerProps {
  open: boolean;
  onClose: () => void;
  lenses: LensMeta[];
  onRefreshLenses: () => Promise<void>;
  onRunLens?: (lensId: string) => void;
  courseLocked?: boolean;
  lang: Lang;
}

/**
 * Thinking Lenses CRUD Studio.
 * - Built-in 10 lenses are read-only.
 * - Custom lens metadata edits NEVER require re-entering the write-only template.
 */
export function LensStudioDrawer({
  open,
  onClose,
  lenses,
  onRefreshLenses,
  onRunLens,
  courseLocked = false,
  lang,
}: LensStudioDrawerProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('自定义');
  const [summary, setSummary] = useState('');
  const [template, setTemplate] = useState('');
  const [replaceTemplate, setReplaceTemplate] = useState(true);
  const [contexts, setContexts] = useState<LensContext[]>(['tutor_followup', 'little_ask']);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [transferBusy, setTransferBusy] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  const handleExportLenses = async (id?: string, filename?: string) => {
    setTransferBusy(true);
    try {
      const bundle = await studyApi.exportLenses(id);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || (id ? `lens-${id}.json` : 'naiwa-coach-lenses.json');
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1200);
      toast.success(lang === 'zh' ? `已导出 ${bundle.lenses.length} 个自定义透镜 JSON` : 'Exported lens JSON');
    } catch (err) {
      toast.error(friendlyError(err).message);
    } finally {
      setTransferBusy(false);
    }
  };

  const handleImportLensesFile = async (file: File | null) => {
    if (!file) return;
    setTransferBusy(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as LensBundle;
      const res = await studyApi.importLenses(parsed);
      await onRefreshLenses();
      playSound('crystal');
      toast.success(
        lang === 'zh' ? `成功导入 ${res.imported} 个自定义透镜` : `Imported ${res.imported} custom lens(es)`,
      );
    } catch (err) {
      toast.error(friendlyError(err).message);
    } finally {
      setTransferBusy(false);
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  useEffect(() => {
    if (!open) {
      setFormOpen(false);
      setEditingId(null);
    }
  }, [open]);

  const startCreate = () => {
    setEditingId(null);
    setTitle('');
    setCategory('自定义');
    setSummary('');
    setTemplate('');
    setReplaceTemplate(true);
    setContexts(['tutor_followup', 'little_ask']);
    setFormOpen(true);
  };

  const startEdit = (lens: LensMeta) => {
    setEditingId(lens.id);
    setTitle(lens.title);
    setCategory(lens.category || '自定义');
    setSummary(lens.summary);
    setTemplate('');
    setReplaceTemplate(false);
    setContexts(
      lens.recommended_contexts?.length
        ? [...lens.recommended_contexts]
        : ['tutor_followup', 'little_ask'],
    );
    setFormOpen(true);
  };

  const toggleContext = (ctx: LensContext) => {
    setContexts((prev) =>
      prev.includes(ctx) ? prev.filter((c) => c !== ctx) : [...prev, ctx],
    );
  };

  const handleSave = async () => {
    const cleanTitle = title.trim();
    const cleanCategory = category.trim() || '自定义';
    const cleanSummary = summary.trim();
    const cleanTemplate = template.trim();

    if (cleanTitle.length < 1 || cleanTitle.length > 80) {
      toast.error(lang === 'zh' ? '名称须为 1–80 字' : 'Title must be 1–80 chars');
      return;
    }
    if (cleanSummary.length < 1 || cleanSummary.length > 500) {
      toast.error(lang === 'zh' ? '描述须为 1–500 字' : 'Summary must be 1–500 chars');
      return;
    }
    if (cleanCategory.length < 1 || cleanCategory.length > 40) {
      toast.error(lang === 'zh' ? '类别须为 1–40 字' : 'Category must be 1–40 chars');
      return;
    }
    if (!editingId || replaceTemplate) {
      if (cleanTemplate.length < 5 || cleanTemplate.length > 8000) {
        toast.error(lang === 'zh' ? '模板正文须为 5–8000 字' : 'Template must be 5–8000 chars');
        return;
      }
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        ...(editingId ? { id: editingId } : {}),
        title: cleanTitle,
        category: cleanCategory,
        summary: cleanSummary,
        recommended_contexts: contexts,
        ...(!editingId || replaceTemplate ? { template: cleanTemplate } : {}),
      };
      await apiPost<LensMeta>('lens_save', payload);
      await onRefreshLenses();
      playSound('snap');
      setFormOpen(false);
      setEditingId(null);
      toast.success(
        editingId
          ? lang === 'zh' ? '已更新自定义透镜' : 'Custom lens updated'
          : lang === 'zh' ? '已创建自定义透镜' : 'Custom lens created',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (lens: LensMeta) => {
    setDeletingId(lens.id);
    try {
      await apiPost('lens_delete', { id: lens.id });
      await onRefreshLenses();
      playSound('pebble');
      toast.success(
        lang === 'zh'
          ? `已删除透镜「${lens.title}」（历史教学回合已保留）`
          : `Deleted "${lens.title}" (historical turns kept)`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  };

  const builtins = lenses.filter((l) => l.builtin);
  const customs = lenses.filter((l) => !l.builtin);

  return (
    <VaulDrawerShell
      open={open}
      onClose={onClose}
      overlayId="lens-studio-drawer"
      testId="lens-studio-drawer"
      maxWidthClass="max-w-2xl"
      panelClassName="pt-20 sm:pt-24"
    >
            <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Sparkles className="size-4 text-[var(--accent)]" />
                <div>
                  <h2 className="text-base font-bold text-[var(--ink)]">
                    {lang === 'zh' ? 'Thinking Lenses · 认知透镜工坊' : 'Thinking Lenses Studio'}
                  </h2>
                  <p className="text-[11px] text-[var(--mute)]">
                    {lang === 'zh'
                      ? '内置 10 套只读保护 · 自定义模板只写不回显 · 全局可用、学情按课隔离'
                      : '10 read-only built-ins · Write-only custom templates'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={lang === 'zh' ? '关闭透镜工坊' : 'Close Lens Studio'}
                className="rounded-xl p-1.5 text-[var(--mute)] hover:bg-[var(--side)] cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              {/* Create / Edit Form */}
              {formOpen ? (
                <section className="rounded-2xl border border-[var(--accent)]/40 bg-[var(--card)] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-[var(--ink)]">
                      {editingId
                        ? lang === 'zh' ? '编辑自定义透镜' : 'Edit Custom Lens'
                        : lang === 'zh' ? '新建自定义透镜' : 'Create Custom Lens'}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setFormOpen(false)}
                      className="text-[11px] text-[var(--mute)] hover:text-[var(--ink)] cursor-pointer"
                    >
                      {lang === 'zh' ? '取消' : 'Cancel'}
                    </button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span className="font-semibold text-[var(--ink)]">
                        {lang === 'zh' ? '名称 (1–80 字)' : 'Title (1–80 chars)'}
                      </span>
                      <input
                        type="text"
                        maxLength={80}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder={lang === 'zh' ? '例如：检查单位' : 'e.g. Unit Check'}
                        className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-semibold text-[var(--ink)]">
                        {lang === 'zh' ? '类别 (1–40 字)' : 'Category (1–40 chars)'}
                      </span>
                      <input
                        type="text"
                        maxLength={40}
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                      />
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <span className="font-semibold text-[var(--ink)]">
                      {lang === 'zh' ? '简介 (1–500 字)' : 'Summary (1–500 chars)'}
                    </span>
                    <input
                      type="text"
                      maxLength={500}
                      value={summary}
                      onChange={(e) => setSummary(e.target.value)}
                      placeholder={lang === 'zh' ? '逐行检查量纲与换算' : 'Verify units step by step'}
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink)]"
                    />
                  </label>

                  <div className="space-y-1.5">
                    <span className="font-semibold text-[var(--ink)]">
                      {lang === 'zh' ? '推荐入口场景 (recommended_contexts)' : 'Recommended Contexts'}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {ALL_CONTEXTS.map((ctx) => {
                        const checked = contexts.includes(ctx);
                        return (
                          <button
                            key={ctx}
                            type="button"
                            onClick={() => toggleContext(ctx)}
                            className={cn(
                              'rounded-full border px-2.5 py-1 text-[11px] font-medium cursor-pointer transition-colors',
                              checked
                                ? 'border-[var(--accent)] bg-[var(--tint)] text-[var(--accent)] font-semibold'
                                : 'border-[var(--line)] bg-[var(--paper)] text-[var(--mute)]',
                            )}
                          >
                            {lang === 'zh' ? LENS_CONTEXT_LABELS[ctx].zh : LENS_CONTEXT_LABELS[ctx].en}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    {editingId ? (
                      <label className="inline-flex items-center gap-2 text-[11px] font-medium text-[var(--ink)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={replaceTemplate}
                          onChange={(e) => setReplaceTemplate(e.target.checked)}
                        />
                        <span>
                          {lang === 'zh'
                            ? '同时替换模板正文（不勾选则仅更新元数据，保留原模板）'
                            : 'Replace template (leave unchecked to edit metadata only)'}
                        </span>
                      </label>
                    ) : null}

                    {!editingId || replaceTemplate ? (
                      <>
                        <textarea
                          rows={4}
                          maxLength={8000}
                          value={template}
                          onChange={(e) => setTemplate(e.target.value)}
                          placeholder={
                            lang === 'zh'
                              ? '输入教学引导模板（5–8000 字，模板只写不回显；不能包含本机路径或覆盖证据/权限约束）'
                              : 'Enter write-only instruction template (5–8000 chars)...'
                          }
                          className="w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 font-mono text-xs text-[var(--ink)]"
                        />
                        <div className="flex items-start gap-1.5 text-[10px] text-[var(--warn)]">
                          <AlertTriangle className="size-3 shrink-0 mt-0.5" />
                          <span>
                            {lang === 'zh'
                              ? '模板仅作教学偏好保存，不回显至列表/事件；不可包含私人路径或覆盖证据隔离规则。'
                              : 'Templates are write-only and never returned by APIs.'}
                          </span>
                        </div>
                      </>
                    ) : null}
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setFormOpen(false)}
                      className="rounded-xl border border-[var(--line)] px-3 py-1.5 text-xs text-[var(--mute)] cursor-pointer"
                    >
                      {lang === 'zh' ? '取消' : 'Cancel'}
                    </button>
                    <button
                      type="button"
                      data-testid="lens-save-btn"
                      disabled={saving}
                      onClick={handleSave}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-1.5 text-xs font-semibold text-[var(--solid-ink)] cursor-pointer disabled:opacity-60"
                    >
                      {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
                      <span>{lang === 'zh' ? '保存透镜' : 'Save Lens'}</span>
                    </button>
                  </div>
                </section>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="lens-new-btn"
                    onClick={startCreate}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--solid)] px-4 py-2 text-xs font-semibold text-[var(--solid-ink)] hover:brightness-110 cursor-pointer"
                  >
                    <Plus className="size-3.5" />
                    <span>{lang === 'zh' ? '新建自定义透镜' : 'New Custom Lens'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={transferBusy}
                    data-testid="lens-import-btn"
                    onClick={() => importInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
                  >
                    <Upload className="size-3.5 text-[var(--accent)]" />
                    <span>{lang === 'zh' ? '导入 JSON' : 'Import JSON'}</span>
                  </button>
                  <input
                    ref={importInputRef}
                    type="file"
                    accept=".json,application/json"
                    hidden
                    onChange={(e) => void handleImportLensesFile(e.target.files?.[0] ?? null)}
                  />
                  {customs.length > 0 ? (
                    <button
                      type="button"
                      disabled={transferBusy}
                      data-testid="lens-export-all-btn"
                      onClick={() => void handleExportLenses()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
                    >
                      <Download className="size-3.5 text-[var(--accent)]" />
                      <span>{lang === 'zh' ? '导出全部 JSON' : 'Export JSON'}</span>
                    </button>
                  ) : null}
                </div>
              )}

              {/* Custom Lenses */}
              <section className="space-y-2">
                <h3 className="font-bold text-[var(--ink)]">
                  {lang === 'zh' ? `自定义透镜 (${customs.length})` : `Custom Lenses (${customs.length})`}
                </h3>
                {customs.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[var(--line)] p-4 text-center text-[var(--mute)]">
                    {lang === 'zh' ? '尚无自定义透镜，点击上方按钮创建。' : 'No custom lenses yet.'}
                  </div>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {customs.map((lens) => (
                      <div
                        key={lens.id}
                        className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3.5 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate font-bold text-[var(--ink)]">{lens.title}</div>
                            <span className="inline-block rounded-full bg-[var(--tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                              {lens.category}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={transferBusy}
                              onClick={() => void handleExportLenses(lens.id, `${lens.title}.lens.json`)}
                              title={lang === 'zh' ? '导出此透镜 JSON' : 'Export JSON'}
                              className="rounded-lg p-1 text-[var(--mute)] hover:bg-[var(--side)] hover:text-[var(--accent)] cursor-pointer"
                            >
                              <Download className="size-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => startEdit(lens)}
                              title={lang === 'zh' ? '编辑元数据或替换模板' : 'Edit'}
                              className="rounded-lg p-1 text-[var(--mute)] hover:bg-[var(--side)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              <Edit3 className="size-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={deletingId === lens.id}
                              onClick={() => handleDelete(lens)}
                              title={lang === 'zh' ? '删除（保留历史回合）' : 'Delete'}
                              className="rounded-lg p-1 text-[var(--mute)] hover:bg-[var(--danger-tint)] hover:text-[var(--danger)] cursor-pointer"
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          </div>
                        </div>
                        <p className="text-[11px] text-[var(--mute)]">{lens.summary}</p>
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex flex-wrap gap-1">
                            {lens.recommended_contexts?.map((c) => (
                              <span
                                key={c}
                                className="rounded bg-[var(--side)] px-1.5 py-0.5 text-[9px] text-[var(--mute)]"
                              >
                                {LENS_CONTEXT_LABELS[c]?.[lang] ?? c}
                              </span>
                            ))}
                          </div>
                          {onRunLens && !courseLocked ? (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onRunLens(lens.id);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-[var(--tint)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)] cursor-pointer"
                            >
                              <Play className="size-2.5" />
                              <span>{lang === 'zh' ? '运行' : 'Run'}</span>
                            </button>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Built-in Lenses (Read-only) */}
              <section className="space-y-2">
                <h3 className="flex items-center gap-1.5 font-bold text-[var(--ink)]">
                  <Lock className="size-3.5 text-[var(--mute)]" />
                  <span>
                    {lang === 'zh' ? `内置认知透镜 (${builtins.length} · 只读)` : `Built-in Lenses (${builtins.length} · Read-only)`}
                  </span>
                </h3>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {builtins.map((lens) => (
                    <div
                      key={lens.id}
                      className="rounded-2xl border border-[var(--line)] bg-[var(--paper)]/75 p-3 space-y-2"
                    >
                      <div className="flex items-start gap-2.5">
                        <OpticalBadge
                          src={getLensAsset(lens.id)}
                          assetId={lens.id}
                          alt={lens.title}
                          size="md"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="truncate font-bold text-[var(--ink)]">{lens.title}</div>
                              <div className="mt-0.5 flex items-center gap-1">
                                <span className="rounded-full bg-[var(--side)] px-2 py-0.5 text-[10px] text-[var(--mute)]">
                                  {lens.category}
                                </span>
                                <span className="font-mono text-[9px] text-[var(--mute)] truncate">{lens.id}</span>
                              </div>
                            </div>
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--side)] px-2 py-0.5 text-[10px] text-[var(--mute)] shrink-0">
                              <Lock className="size-2.5" />
                              <span>{lang === 'zh' ? '只读' : 'RO'}</span>
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] text-[var(--mute)] leading-relaxed">{lens.summary}</p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap gap-1">
                          {lens.recommended_contexts?.map((c) => (
                            <span
                              key={c}
                              className="rounded bg-[var(--card)] border border-[var(--line)] px-1.5 py-0.5 text-[9px] text-[var(--mute)]"
                            >
                              {LENS_CONTEXT_LABELS[c]?.[lang] ?? c}
                            </span>
                          ))}
                        </div>
                        {onRunLens && !courseLocked ? (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onRunLens(lens.id);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-[var(--tint)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)] cursor-pointer"
                          >
                            <Play className="size-2.5" />
                            <span>{lang === 'zh' ? '运行' : 'Run'}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
    </VaulDrawerShell>
  );
}
