import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ClipboardPlus, CopyCheck, FileImage, X } from 'lucide-react';
import { apiPost, MAX_UPLOAD_BYTES, uploadMedia } from '@/lib/api';
import type { Lang, MediaItem } from '@/lib/types';
import { useOverlayLayer } from '@/lib/overlayStack';
import { useDialogFocus } from '@/lib/dialogFocus';
import { toast } from './ui/sonner';

interface Item { file?: File; text?: string }
type CaptureResult = { course: string; existing: boolean; page_id: number; question_id: number | null };
type Props = Item & {
  course: string; lang: Lang; onClose: () => void;
  onSaved: (saved: CaptureResult) => void; onVision: (picture: MediaItem) => void;
};

export function useQuickPaste(enabled: boolean, onRequest: (item: Item) => void) {
  useEffect(() => {
    if (!enabled) return;
    function paste(event: ClipboardEvent) {
      const target = event.target;
      if (event.defaultPrevented || !event.clipboardData || !(target instanceof HTMLElement)
        || target.isContentEditable || target.closest('input,textarea,select,[role="textbox"],[role="combobox"],[data-shortcuts="off"]')) return;
      const image = Array.from(event.clipboardData.items).find(item => ['image/png', 'image/jpeg'].includes(item.type));
      const file = image?.getAsFile();
      const text = file ? '' : event.clipboardData.getData('text/plain');
      if (file || text.trim()) {
        event.preventDefault();
        onRequest(file ? { file } : { text });
      }
    }
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [enabled, onRequest]);
}

export function QuickCapture({ course, lang, file, text: initial, onClose, onSaved, onVision }: Props) {
  const zh = lang === 'zh';
  const root = useRef<HTMLDivElement>(null);
  const [picture, setPicture] = useState(file);
  const [preview, setPreview] = useState('');
  const [text, setText] = useState(initial ?? '');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const { zClass } = useOverlayLayer('quick-capture', 'modal', true, () => { if (!saving.current) onClose(); });
  useDialogFocus(root, true);
  useEffect(() => {
    if (!picture || picture.size > MAX_UPLOAD_BYTES) { setPreview(''); return; }
    const url = URL.createObjectURL(picture);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [picture]);
  const large = !!picture && picture.size > MAX_UPLOAD_BYTES;
  const invalid = text.length > 32000 || answer.length > 12000 || large || (!text.trim() && (!picture || !!answer.trim()));
  async function save(vision = false) {
    if (saving.current || (vision ? !picture || large : invalid)) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const media = picture ? await uploadMedia(course, picture) : undefined;
      if (vision && media) { onVision(media); return; }
      const result = await apiPost<CaptureResult>('quick_capture', {
        course, text, ...(answer.trim() && { answer }), ...(media && { media_id: media.id }),
      });
      toast.success(result.existing
        ? (zh ? '本课已收录，保留原记录。' : 'Already in this course.')
        : result.question_id ? (zh ? '已收录并生成自测题。' : 'Saved with a practice question.')
          : (zh ? '已加入本课资料，可用搜索查找。' : 'Saved to your searchable course sources.'));
      onSaved(result);
    } catch {
      setError(zh ? '保存未完成，请检查内容和本地连接。草稿已保留。' : 'Could not save. Check the content and local connection. Your draft is intact.');
    } finally { setBusy(false); saving.current = false; }
  }
  return (
    <div className={'nw-shade ' + zClass} onClick={event => { if (event.currentTarget === event.target && !busy) onClose(); }}>
      <div ref={root} data-testid="quick-capture" role="dialog" aria-modal="true" aria-label={zh ? '快速收录' : 'Quick capture'} className="nw-capture nw-sheet"
        onPaste={e => {
          const img = Array.from(e.clipboardData.files).find(f => ['image/png', 'image/jpeg'].includes(f.type));
          if (img && !busy) { e.preventDefault(); setPicture(img); }
        }}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save();
          }
        }}>
        <header className="nw-heading">
          <h2><ClipboardPlus />{zh ? '快速收录' : 'Quick capture'}</h2>
          <button className="nw-icon" disabled={busy} onClick={onClose} aria-label={zh ? '取消' : 'Cancel'}><X /></button>
        </header>
        <p className="nw-help">{zh ? '保存到「' + course + '」的本地资料，不调用模型。' : 'Saved locally in ' + course + '. No model call.'}</p>
        {picture && <div className="nw-clip-image">
          {preview && <img src={preview} alt={zh ? '待保存截图' : 'Clipboard preview'} />}
          <button className="nw-icon" aria-label={zh ? '移除图片' : 'Remove image'} disabled={busy} onClick={() => setPicture(undefined)}><X /></button>
        </div>}
        <label>{zh ? '资料正文或题干' : 'Source or question'}
          <textarea className="nw-input" data-autofocus data-testid="capture-text" rows={4} value={text} disabled={busy} onChange={e => setText(e.target.value)}
            placeholder={zh ? '粘贴文字或 PNG、JPEG 截图' : 'Paste text, PNG or JPEG'} />
        </label>
        <label>{zh ? '参考答案（选填，填写后生成自测题）' : 'Reference answer (optional, creates a question)'}
          <textarea className="nw-input" data-testid="capture-answer" rows={2} value={answer} disabled={busy} onChange={e => setAnswer(e.target.value)} />
        </label>
        {(error || large || text.length > 32000 || answer.length > 12000 || (answer.trim() && !text.trim())) &&
          <p role="alert" className="nw-error">{error || (large ? (zh ? '图片不能超过 6 MiB。' : 'Maximum image size is 6 MiB.')
            : !text.trim() ? (zh ? '请为自测题添加题干。' : 'Add the question first.')
            : (zh ? '正文上限 32,000 字，答案上限 12,000 字。' : 'Text limit 32,000. Answer limit 12,000.'))}</p>}
        <footer className="nw-actions">
          {picture && <button className="nw-btn" disabled={large || busy} onClick={() => void save(true)}>
            <FileImage />{zh ? '仅用图去识图' : 'Open image in Vision'}<ArrowUpRight /></button>}
          <button className="nw-btn primary" data-testid="capture-save" disabled={invalid || busy} onClick={() => void save()}>
            <CopyCheck />{zh ? '保存到本课' : 'Save to course'} <kbd>Ctrl ↵</kbd></button>
        </footer>
      </div>
    </div>
  );
}
