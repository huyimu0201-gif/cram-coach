import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Copy, FolderPlus, Settings2, X } from 'lucide-react';
import type { Lang } from '@/lib/types';
import { useDialogFocus } from '@/lib/dialogFocus';
import { useOverlayLayer } from '@/lib/overlayStack';
import { toast } from '@/components/ui/sonner';
import '@/styles/guide.css';

export interface OnboardingModalProps {
  open: boolean;
  onSkip: () => void;
  onComplete: () => void;
  onOpenSettings: () => void;
  onStartAtlasDemo: () => Promise<void>;
  onClearAtlasDemo: () => Promise<void>;
  onOpenImport: (prefill?: { name?: string }) => void;
  hasAtlasDemo: boolean;
  loadingDemo: boolean;
  lang: Lang;
}

const topics = [
  ['开始', 'Start'], ['资料', 'Library'], ['模型', 'Models'], ['练习', 'Practice'], ['手机', 'Mobile'], ['MCP', 'MCP'],
] as const;
const examples = [
  ['mcp-codex-add', 'Codex', 'codex mcp add naiwa-coach -- naiwa-coach mcp'],
  ['mcp-claude-add', 'Claude Code', 'claude mcp add naiwa-coach -- naiwa-coach mcp'],
  ['mcp-cmd', 'stdio', 'naiwa-coach mcp'],
  ['mcp-json', 'JSON', '{"mcpServers":{"naiwa-coach":{"command":"naiwa-coach","args":["mcp"]}}}'],
  ['skill-path', 'Skill', 'skills/cram-coach/SKILL.md'],
] as const;
function CopyExample({ id, title, value, zh }: { id: string; title: string; value: string; zh: boolean }) {
  const [copied, setCopied] = useState(false);
  return <div className="nw-guide-copy">
    <span>{title}</span>
    <button type="button" className="nw-btn quiet" data-testid={'onboarding-copy-' + id} onClick={async () => {
      try { await navigator.clipboard.writeText(value); setCopied(true); }
      catch { toast.error(zh ? '请选中文字手动复制。' : 'Select the text to copy it manually.'); }
    }}>{copied ? <Check /> : <Copy />}{copied ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}</button>
    <code>{value}</code>
  </div>;
}
const zhPages = [
  ['从第一道题开始', '想先看效果，可以打开 Atlas。示例课有讲义和练习题，学完可在课程与数据里移入回收站。', '日常学习从「今日学习」开始。先选时间，再打开排在最前面的题目。临时只有几分钟时，选 3 分钟救急包。'],
  ['把讲义与试卷分开', '导入前先预览。把真题和必考范围标为 T0，常规讲义标为 T1，拓展材料标为 T2。拆卷时可单独指定答案卷。', '临时遇到好题，在工作台空白处按 Ctrl + V。填写参考答案可同时生成自测题。确认后保存在本课，输入框内仍是普通粘贴。', '「课程与数据」可以改名、归档或找回 7 天内删除的课程。恢复时间机器快照会替换整个学习库，先同步手机记录。'],
  ['先确定资料会去哪里', '课程和学习记录存入本机 SQLite。使用离线导入和本地题库可以直接开始。自动发现嵌入模型只探测本机 Ollama，不下载模型。', '外部模型需要显式配置，可能接收查询、相关资料片段、作答或图片。在电脑运行的命令行工具也可能联网。查看「设置」中的任务和服务后再启用。', '扫描页可选择识图。封存试卷另需明确允许，拆卷时只处理选中的试卷和答案卷。'],
  ['先想一步，再看提示', '分步精讲先问原理、再问设定与求解，最后用变式检查迁移。考前一天和考试当天可切换速通，变式仍要自己做。', '闭卷独立做对两次，且复测至少间隔 4 小时，才可消除 T0 红牌。冲刺模式只影响排序和展示。', '用 Alt + 1–6 切换学习视图，Ctrl + K 搜索。刷题时用空格推进，闪卡翻面后用 0–5 评分。Esc 返回上一层。'],
  ['出门前，打开一次口袋复习', '电脑与手机加入同一可信局域网。用手机打开配对地址，添加到主屏幕，再从主屏幕打开并输入 PIN。选课后等到「离线可用」。', '在题卡上作答并揭晓，再点选或左右滑动评分。回到原网络后打开同一地址同步，确认待同步记录清空后再清理浏览器数据。', '普通局域网 HTTP 只支持当前页面断网续练。离线重开需受手机信任且覆盖所用地址的 HTTPS 证书。'],
  ['把课程接入自己的工具', '任选适合客户端的一条命令。启动后调用 list_courses 核对连接。主命令为 naiwa-coach，兼容原命令 cram-coach。', '通过 MCP 返回的课程资料也会交给所连接的客户端，请先确认客户端的处理方式。'],
];
const enPages = [
  ['Start with one question', 'Open Atlas to try a sample course with notes and questions. Remove it later from Library.', 'In Today, choose a budget and open the first task. The rescue set fits a three-minute break.'],
  ['Separate notes from papers', 'Preview the import first. Use T0 for past papers and essentials, T1 for ordinary notes and T2 for extra reading. You can pair a paper with a separate answer sheet.', 'Paste outside a text field with Ctrl + V. Add a key to create a practice question. Confirm to save in the current course.', 'In Library, rename or archive courses and recover deletions within seven days. A time machine restore replaces the entire library. Sync phones first.'],
  ['Check where your data goes', 'Course data and study records live in SQLite on this computer. Offline import and practice work without a model. Auto-discovery only checks local Ollama for installed embedding models.', 'External services require explicit setup. They may receive queries, excerpts, answers or images. CLI tools on your computer may also use a network. Check task routing in Settings.', 'Scan recognition is optional. Sealed exam papers require separate consent. Splitting a paper processes only the selected paper and answer sheet.'],
  ['Think before you reveal', 'Tutor moves from intuition through setup and solution to a variant. On exam day or the day before, speedrun reveals the original. You still solve the variant.', 'A T0 red card needs two consecutive correct closed-book attempts at least four hours apart without help. Sprint mode only changes ranking and presentation.', 'Alt + 1–6 switches views. Ctrl + K searches. Space advances practice. Grade a revealed card with 0–5. Escape closes one layer.'],
  ['Prepare your phone before leaving', 'Join the same trusted network. Open the pairing address and add it to your home screen. Launch from there, enter the PIN and choose a course. Wait for “Offline ready”.', 'After recall, reveal and grade with a tap or swipe. Reopen the same address on your original network to sync. Wait for the pending count to clear before removing browser data.', 'Plain LAN HTTP can keep an open page running offline. Relaunching offline requires HTTPS with a trusted certificate covering the address in use.'],
  ['Connect your tools', 'Choose one setup for your client, then call list_courses to verify. The main command is naiwa-coach. The legacy cram-coach alias also works.', 'MCP returns course content to your chosen client. Check how it handles that content before connecting.'],
];

export function OnboardingModal(p: OnboardingModalProps) {
  const zh = p.lang === 'zh';
  const [step, setStep] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLElement>(null);
  const { zClass } = useOverlayLayer('guide', 'onboarding', p.open, p.onSkip);
  useDialogFocus(root, p.open);
  const [title, ...paragraphs] = (zh ? zhPages : enPages)[step];
  function move(next: number) {
    setStep(next);
    body.current?.scrollTo({ top: 0, behavior: 'instant' });
  }
  if (!p.open) return null;
  return <div className={'nw-shade ' + zClass} onClick={e => { if (e.target === e.currentTarget) p.onSkip(); }}>
    <div ref={root} className="nw-sheet nw-guide" role="dialog" aria-modal="true" aria-label={zh ? '使用指南' : 'Guide'}>
      <header><img src="/assets/app-icon-192.png" alt="" width="32" height="32" /><b>NaiWa Coach</b>
        <button type="button" className="nw-icon" onClick={p.onSkip} data-testid="onboarding-skip-btn" aria-label={zh ? '关闭指南' : 'Close tour'}><X /></button>
      </header>
      <div className="nw-segment" role="group" aria-label={zh ? '主题' : 'Topics'}>
        {topics.map(([cn, en], i) => <button key={en} type="button" aria-pressed={i === step}
          data-testid={'onboarding-tab-' + (i + 1)} onClick={() => move(i)}>{zh ? cn : en}</button>)}
      </div>
      <article ref={body} data-testid={'onboarding-step-' + (step + 1)} tabIndex={0}>
        <h2 aria-live="polite">{title}</h2>
        {paragraphs.map(line => <p key={line}>{line}</p>)}
        {step === 0 && <div className="nw-actions">
          <button className="nw-btn" onClick={p.onStartAtlasDemo} disabled={p.loadingDemo} data-testid="onboarding-atlas-btn">{zh ? '打开 Atlas 示例课' : 'Try Atlas'}</button>
          {p.hasAtlasDemo && <button className="nw-btn quiet" data-testid="onboarding-clear-atlas-btn" onClick={p.onClearAtlasDemo} disabled={p.loadingDemo}>{zh ? '移除示例课' : 'Remove sample'}</button>}
        </div>}
        {step === 1 && <button className="nw-btn" onClick={() => p.onOpenImport()} data-testid="onboarding-open-import-btn"><FolderPlus />{zh ? '导入资料' : 'Import'}</button>}
        {step === 2 && <button className="nw-btn" onClick={p.onOpenSettings} data-testid="onboarding-open-settings-btn"><Settings2 />{zh ? '查看模型设置' : 'Open settings'}</button>}
        {step === 4 && <CopyExample id="lan" title={zh ? '可信 HTTPS 配对' : 'Pair over HTTPS'} zh={zh}
          value="naiwa-coach serve --lan --cert chain.pem --key key.pem" />}
        {step === 5 && examples.map(([id, label, value]) => <CopyExample key={id} id={id} title={label} value={value} zh={zh} />)}
      </article>
      <footer>
        <span>{step + 1} / {topics.length}</span>
        {step > 0 && <button className="nw-btn quiet" onClick={() => move(step - 1)}><ArrowLeft />{zh ? '上一步' : 'Back'}</button>}
        {step < topics.length - 1 ? <button className="nw-btn primary" data-testid="onboarding-next-btn" onClick={() => move(step + 1)}>
          {zh ? '下一步' : 'Next'} <ArrowRight /></button> :
          <button className="nw-btn primary" data-testid="onboarding-finish-btn" onClick={p.onComplete}>{zh ? '完成' : 'Done'}</button>}
      </footer>
    </div>
  </div>;
}
