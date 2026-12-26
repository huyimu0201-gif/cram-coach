import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Tag } from 'lucide-react';
import type { ColumnDef } from '@tanstack/react-table';
import { apiPost } from '@/lib/api';
import { mistakeTagLabel } from '@/lib/i18n';
import type { MistakeRadarResponse } from '@/lib/types';
import { formatTimeMs } from '@/lib/utils';
import type { PracticeViewProps } from '@/views/PracticeView';
import { PrismProgressBar } from './ui/PrismPrimitives';
import { DataTable } from './ui/DataTable';

/** The dashboard and table are not loaded until the disclosure opens. */
export default function PracticeRadar({ course, lang, onJumpToConcept, onRunLens, revision }:
  Pick<PracticeViewProps, 'course' | 'lang' | 'onJumpToConcept' | 'onRunLens'> & { revision: number },
) {
  const [radar, setRadar] = useState<MistakeRadarResponse | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    apiPost<MistakeRadarResponse>('mistake_radar', { course }).then(
      result => { if (active) setRadar(result); },
      err => { if (active) setError(err instanceof Error ? err.message : String(err)); },
    );
    return () => { active = false; };
  }, [course, revision]);

  const maxTagCount = useMemo(() => {
    const vals = Object.values(radar?.by_tag ?? {});
    return Math.max(1, ...vals);
  }, [radar]);

  const maxChapterCount = useMemo(() => {
    const vals = Object.values(radar?.by_chapter ?? {});
    return Math.max(1, ...vals);
  }, [radar]);

  const weakColumns = useMemo<ColumnDef<MistakeRadarResponse['weak_points'][number], unknown>[]>(
    () => [
      {
        accessorKey: 'title',
        header: lang === 'zh' ? '考点 / 章节' : 'Concept / Chapter',
        cell: ({ row }) => (
          <div>
            <div className="font-semibold text-[var(--ink)]">{row.original.title || row.original.chapter}</div>
            <div className="text-xs text-[var(--mute)]">{row.original.chapter}</div>
          </div>
        ),
      },
      {
        accessorKey: 'count',
        header: lang === 'zh' ? '错次' : 'Misses',
        cell: (info) => (
          <span className="cc-badge-danger rounded-full px-2 py-0.5 font-mono text-xs font-bold">
            {String(info.getValue())}
          </span>
        ),
      },
      {
        id: 'actions',
        header: lang === 'zh' ? '操作' : 'Action',
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex items-center gap-1">
            {row.original.concept_id !== null ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onJumpToConcept(row.original.concept_id!);
                }}
                className="rounded-lg bg-[var(--tint)] px-2 py-1.5 text-xs min-h-[var(--control-h)] font-semibold text-[var(--accent)] cursor-pointer"
              >
                {lang === 'zh' ? '精讲' : 'Tutor'}
              </button>
            ) : null}
            {onRunLens ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRunLens('explain_twice', {
                    conceptId: row.original.concept_id,
                    topic: row.original.title || row.original.chapter,
                  });
                }}
                className="rounded-lg border border-[var(--line)] px-2 py-1.5 text-xs min-h-[var(--control-h)] text-[var(--ink)] cursor-pointer"
              >
                {lang === 'zh' ? '透镜' : 'Lens'}
              </button>
            ) : null}
          </div>
        ),
      },
    ],
    [lang, onJumpToConcept, onRunLens],
  );
  if (error) return <p role="alert" className="study-assistance">{error}</p>;
  if (!radar) return <p className="study-caption" role="status">{lang === 'zh' ? '读取中…' : 'Loading…'}</p>;
  return (
    <div className="study-stack">
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--mute)]">
          <Tag className="size-3.5" />
          <span>{lang === 'zh' ? '错因分布' : 'By Mistake Tag'}</span>
        </div>
        {Object.keys(radar?.by_tag ?? {}).length === 0 ? (
          <p className="text-sm text-[var(--mute)]">
            {lang === 'zh' ? '暂无错因记录，完成刷题、截图收藏或 FSRS 评分后自动聚合。' : 'No mistake records yet.'}
          </p>
        ) : (
          <div className="space-y-2">
            {Object.entries(radar?.by_tag ?? {})
              .sort((a, b) => b[1] - a[1])
              .map(([tag, count]) => (
                <div key={tag} className="space-y-1">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-[var(--ink)]">{mistakeTagLabel(tag, lang)}</span>
                    <span className="font-mono text-[var(--mute)]">{count}</span>
                  </div>
                  <PrismProgressBar value={count} max={maxTagCount} tone="warn" />
                </div>
              ))}
          </div>
        )}
      </div>

      {Object.keys(radar?.by_chapter ?? {}).length > 0 ? (
        <div className="space-y-2">
          <div className="text-sm font-semibold text-[var(--mute)]">
            {lang === 'zh' ? '章节薄弱热力' : 'By Chapter'}
          </div>
          <div className="space-y-2">
            {Object.entries(radar?.by_chapter ?? {}).map(([ch, count]) => (
              <div key={ch} className="space-y-1">
                <div className="flex items-center justify-between text-sm">
                  <span className="truncate text-[var(--ink)]">{ch}</span>
                  <span className="font-mono text-[var(--mute)]">{count}</span>
                </div>
                <PrismProgressBar value={count} max={maxChapterCount} tone="danger" thin />
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {(radar?.weak_points?.length ?? 0) > 0 ? (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--mute)]">
            <AlertTriangle className="size-3.5 text-[var(--danger)]" />
            <span>{lang === 'zh' ? '优先补漏考点档案' : 'Priority Weak Points'}</span>
          </div>
          <DataTable
            data={radar.weak_points}
            columns={weakColumns}
            searchPlaceholder={lang === 'zh' ? '搜索薄弱考点...' : 'Filter weak points...'}
            emptyText={lang === 'zh' ? '暂无薄弱考点' : 'None'}
            showSearch={radar.weak_points.length > 4}
          />
        </div>
      ) : null}

      {(radar?.recent_notes?.length ?? 0) > 0 ? (
        <div className="space-y-2">
          <div className="text-sm font-semibold text-[var(--mute)]">
            {lang === 'zh' ? '最近复习备注' : 'Recent Review Notes'}
          </div>
          <div className="max-h-48 overflow-y-auto space-y-1.5">
            {radar.recent_notes.map((n, i) => (
              <div
                key={i}
                className="rounded-xl border border-[var(--line)] bg-[var(--paper)]/70 px-3 py-2 text-sm"
              >
                <div className="flex items-center justify-between text-xs text-[var(--mute)] mb-0.5">
                  <span>{n.mistake_tag ? mistakeTagLabel(n.mistake_tag, lang) : 'Note'}</span>
                  <span>{formatTimeMs(n.review_time_ms)}</span>
                </div>
                <div className="text-[var(--ink)]">{n.note}</div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
