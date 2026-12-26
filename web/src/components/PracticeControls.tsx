import { Clock3, ChevronDown } from 'lucide-react';
import { MISTAKE_TAGS, mistakeTagLabel } from '@/lib/i18n';
import { choiceRows } from '@/lib/studyFlow';
import type { Lang, MistakeTag } from '@/lib/types';
import { DraftSlot, type useDraft } from './ui/DraftSlot';
import { StreamMarkdown } from './ui/StreamMarkdown';

export function ReviewNotes({ lang, tag, note, setTag, setNote }: {
  lang: Lang;
  tag: MistakeTag | '';
  note: ReturnType<typeof useDraft<string>>[0];
  setTag: (tag: MistakeTag | '') => void;
  setNote: (note: string) => void;
}) {
  const zh = lang === 'zh';
  return (
    <details className="study-details study-notes">
      <summary>
        <ChevronDown size={15} />{zh ? '错因与笔记' : 'Mistake & notes'}
        {tag && <span className="study-eyebrow">{mistakeTagLabel(tag, lang)}</span>}
      </summary>
      <div className="study-row">
        <select
          value={tag}
          aria-label={zh ? '选择错因' : 'Mistake type'}
          onChange={event => setTag(event.target.value as MistakeTag | '')}
        >
          <option value="">{zh ? '不标错因' : 'No tag'}</option>
          {MISTAKE_TAGS.map(row => <option key={row.tag} value={row.tag}>{row[lang]}</option>)}
        </select>
        <DraftSlot store={note}>
          {value => (
            <input
              type="text"
              aria-label={zh ? '笔记' : 'Note'}
              maxLength={2000}
              placeholder={zh ? '记下下次想提醒自己的事' : 'A reminder for next time'}
              value={value}
              onChange={event => setNote(event.target.value)}
            />
          )}
        </DraftSlot>
      </div>
    </details>
  );
}

export function PracticeChoices({ options, interactive, answer, onChange, lang, gradedKey }: {
  options: string;
  gradedKey?: string;
  interactive: boolean;
  answer: string;
  onChange: (answer: string) => void;
  lang: Lang;
}) {
  const choices = choiceRows(options);
  if (!options) return null;
  if (!choices.length) return <StreamMarkdown content={options} className="study-options" lang={lang} />;
  const normalized = answer.trim().toUpperCase();
  // Leave a free-form derivation intact. Multiple choices may be selected,
  // and tapping the same letter again deselects it.
  const brief = choices.length === 4 && choices.every(item => item.text.length <= 8);
  const editable = interactive && [...normalized].every(ch => choices.some(c => c.letter === ch));
  return (
    <div className="study-choices" data-brief={brief} aria-label={lang === 'zh' ? '选项' : 'Choices'} role="group">
      {choices.map(({ letter, label, text }) => {
        const selected = normalized.includes(letter);
        const body = <><span>{label}</span>{' '}<StreamMarkdown content={text} lang={lang} /></>;
        const correct = gradedKey && /^[A-H]{1,8}$/.test(gradedKey) && gradedKey.includes(letter);
        return editable ? (
          <button
            key={letter}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(selected ? normalized.replaceAll(letter, '') : [...normalized, letter].sort().join(''))}
          >{body}</button>
        ) : (
          <div key={letter} data-correct={Boolean(correct)}>
            {body}
            {correct && <strong aria-label={lang === 'zh' ? '正确选项' : 'Correct'}>✓</strong>}
          </div>
        );
      })}
    </div>
  );
}

export function Timing({ data, lang }: {
  data?: { duration_ms?: number; confidence?: number | null; calibration_gap?: number | null } | null;
  lang: Lang;
}) {
  if (!data) return null;
  const zh = lang === 'zh';
  const gap = data.calibration_gap == null ? null : Math.round(100 * data.calibration_gap);
  return (
    <span className="study-row study-caption">
      {data.duration_ms != null && data.duration_ms > 0 && (
        <span className="study-row">
          <Clock3 size={14} aria-hidden />{Math.max(1, Math.round(data.duration_ms / 1000))} {zh ? '秒' : 's'}
        </span>
      )}
      {data.confidence != null && (
        <span>{zh ? '把握' : 'Expected'} {Math.round(100 * data.confidence)}%</span>
      )}
      {gap != null && (
        <span>{gap === 0 ? zh ? '预判一致' : 'On target'
          : zh ? `${gap > 0 ? '高估' : '低估'} ${Math.abs(gap)} 个百分点`
            : `${gap > 0 ? 'Over' : 'Under'} by ${Math.abs(gap)} pp`}</span>
      )}
    </span>
  );
}
