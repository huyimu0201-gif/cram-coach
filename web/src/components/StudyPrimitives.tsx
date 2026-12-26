import { useEffect, useRef, type ReactNode } from 'react';
import { Check, CheckCircle2, ImagePlus, Loader2, X } from 'lucide-react';
import { uploadMedia } from '@/lib/api';
import type { Lang, LineGrade, MediaItem } from '@/lib/types';
import { DropzoneField } from './ui/DropzoneField';
import { NumberFlow } from './ui/NumberFlow';
import { StreamMarkdown } from './ui/StreamMarkdown';
import { toast } from './ui/sonner';

export function StudySteps({ labels, current, complete, lang, testId }: {
  labels: readonly { zh: string; en: string }[];
  current: number;
  complete?: boolean;
  lang: Lang;
  testId?: string;
}) {
  return (
    <ol className="study-steps" data-testid={testId} aria-label={lang === 'zh' ? '本轮进度' : 'Session progress'}>
      {labels.map((item, index) => {
        const active = index === current - 1;
        const done = complete || index < current - 1;
        const label = item[lang].replace(/^\d+\s+/, '');
        return (
          <li
            key={index}
            data-step={index + 1}
            data-active={active}
            data-done={done}
            aria-current={active ? 'step' : undefined}
            aria-label={`${index + 1} ${label}${done ? lang === 'zh' ? '，已完成' : ', done' : ''}`}
          >
            <span className="study-ordinal" aria-hidden="true">
              {done ? <Check size={14} strokeWidth={2.5} /> : index + 1}
            </span>
            <span className="study-step-label">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function StudyComparison({ response, reference, lang, score, assisted, peeked, children }: {
  response: string;
  reference?: string;
  lang: Lang;
  score?: number | null;
  assisted?: boolean;
  peeked?: boolean;
  children?: ReactNode;
}) {
  const zh = lang === 'zh';
  const graded = typeof score === 'number' && Number.isFinite(score);
  const perfect = graded && score === 100;
  return (
    <div className="study-comparison" data-testid="answer-comparison">
      {score !== undefined || children ? (
        <div className="study-result" role="status">
          <div className="study-row">
            {graded ? (
              <strong className="study-score" data-perfect={perfect}>
                {perfect && <CheckCircle2 size={21} aria-hidden />}
                <NumberFlow value={score} suffix="%" />
              </strong>
            ) : score === null ? <strong>{zh ? '待人工核对' : 'Check manually'}</strong> : null}
            {children}
          </div>
          {assisted || peeked ? (
            <span className="study-assistance">
              {peeked ? zh ? '已揭晓，不计独立通过' : 'Revealed · assisted'
                : zh ? '借助了资料或提示，不计独立通过' : 'Assisted · not independent'}
            </span>
          ) : null}
        </div>
      ) : null}
      <dl className="study-answers">
        <div>
          <dt>{zh ? '我的作答' : 'My answer'}</dt>
          <dd>
            {response ? <StreamMarkdown content={response} lang={lang} /> : (
              <span className="study-caption">{peeked ? zh ? '未作答' : 'Skipped' : zh ? '未记录文字作答' : 'No written response'}</span>
            )}
          </dd>
        </div>
        <div>
          <dt>{zh ? '参考答案' : 'Reference answer'}</dt>
          <dd>
            {reference ? <StreamMarkdown content={reference} lang={lang} /> : (
              <span className="study-caption">{zh ? '暂无标答，请对照原页' : 'No answer key. Check the source.'}</span>
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}

export function LineChecks({ lines, lang, mapChoice }: {
  lines?: LineGrade[]; lang: Lang; mapChoice?: (text: string) => string;
}) {
  if (!lines?.length) return null;
  return (
    <ol className="study-lines" aria-label={lang === 'zh' ? '逐行核对' : 'Line-by-line feedback'}>
      {lines.map((line, index) => (
        <li key={line.number} data-correct={line.mark === '✓'}>
          <span className="study-mark">{line.mark} {line.number}</span>
          <StreamMarkdown
            content={mapChoice && index === lines.length - 1 ? mapChoice(line.text) : line.text}
            lang={lang}
          />
          {line.reason && <span className="study-reason">{mapChoice ? mapChoice(line.reason) : line.reason}</span>}
        </li>
      ))}
    </ol>
  );
}

export function HandwritingInput({ course, photo, onPhoto, busy, onBusy, disabled, lang, shuffled = false }: {
  course: string;
  photo: MediaItem | null;
  onPhoto: (photo: MediaItem | null) => void;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  disabled: boolean;
  lang: Lang;
  shuffled?: boolean;
}) {
  const zh = lang === 'zh';
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, [course]);
  return (
    <div className="study-photo">
      <DropzoneField
        compact
        accept={{ 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'] }}
        maxSize={6 * 1024 * 1024}
        disabled={busy || disabled}
        onFiles={async files => {
          if (!files[0]) return;
          onBusy(true);
          try {
            const media = await uploadMedia(course, files[0]);
            if (alive.current) onPhoto(media);
          } catch (err) {
            if (alive.current) toast.error(err instanceof Error ? err.message : String(err));
          } finally {
            if (alive.current) onBusy(false);
          }
        }}
        onReject={message => toast.error(message)}
        className="study-attach"
      >
        {busy ? <Loader2 className="animate-spin" size={16} /> : <ImagePlus size={16} />}
        <span>
          {photo
            ? zh ? `已附手写图 #${photo.id}` : `Photo #${photo.id} attached`
            : zh ? '附手写图' : 'Attach work'}
        </span>
      </DropzoneField>
      {photo ? (
        <>
          <button
            type="button"
            className="study-icon"
            disabled={busy || disabled}
            aria-label={zh ? '移除手写图' : 'Remove photo'}
            onClick={() => onPhoto(null)}
          >
            <X size={16} />
          </button>
          <p className="study-caption" role="status">
            {zh ? '提交时会将图片发给已配置的视觉模型。' : 'Submitting sends the image to the configured vision model.'}
            {shuffled && (zh ? '选项顺序已打乱，请在作答框补填当前字母。' : 'Options shuffled. Type the displayed letters as well.')}
          </p>
        </>
      ) : null}
    </div>
  );
}
