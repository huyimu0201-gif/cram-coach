export type RecoveryAction = 'resume_exam' | 'reload_latest' | 'configure_api' | 'convert_doc'
  | 'convert_ppt' | 'retry_cli' | 'retry';
export interface FriendlyError { message: string; actionId: RecoveryAction }

/** Accept ApiError, job warnings, network errors or a raw server message. */
export function friendlyError(error: unknown): FriendlyError {
  type Detail = { status?: number; message?: string; warning?: string; error?: string; code?: string };
  const e = error as Detail & { payload?: Detail } | null;
  const text = [error, e?.message, e?.warning, e?.error, e?.code, e?.payload?.error,
    e?.payload?.message, e?.payload?.warning, e?.payload?.code]
    .filter(value => typeof value === 'string' || typeof value === 'number').join(' ');
  if (e?.status === 423 || /\b423\b|exam_locked|闭卷锁/i.test(text))
    return { message: '闭卷考试正在进行。请先返回考场，交卷后再查看资料。', actionId: 'resume_exam' };
  if (e?.status === 409 || /\b409\b|revision_conflict/i.test(text))
    return { message: '内容已经更新。请先保留刚才的输入，再载入最新版本。', actionId: 'reload_latest' };
  if (/antiword/i.test(text))
    return { message: '电脑缺少读取旧版 Word 的工具。请将 .doc 另存为 .docx 再导入。', actionId: 'convert_doc' };
  if (/catppt/i.test(text))
    return { message: '电脑缺少读取旧版幻灯片的工具。请将 .ppt 另存为 .pptx 再导入。', actionId: 'convert_ppt' };
  if (/cli[_\s-]*(?:timeout|timed out|超时)|命令行.*超时/i.test(text))
    return { message: '本地命令行工具响应太慢。请缩短问题，或检查工具是否已经登录后重试。', actionId: 'retry_cli' };
  if (/no[_ ]api|api[_ ]?key|offline|离线|未配置.*(?:模型|API)/i.test(text))
    return { message: '当前无法使用在线模型。可以继续离线学习，也可以到设置里检查模型和 API 密钥。', actionId: 'configure_api' };
  return { message: '这次操作没能完成，请稍后重试。', actionId: 'retry' };
}
