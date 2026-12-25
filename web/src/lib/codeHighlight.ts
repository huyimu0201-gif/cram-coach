export type CodeLanguage = 'http' | 'sql' | 'python' | 'bash' | 'c' | 'asm' | 'log';
export interface CodeToken {
  kind: 'plain' | 'keyword' | 'comment' | 'string' | 'number' | 'operator' | 'variable' | 'error';
  text: string;
}
export interface CodeLine {
  lineNumber: number;
  suspicious: boolean;
  tokens: CodeToken[];
}

const vocabulary: Record<CodeLanguage, string> = {
  http: 'get post delete put patch head options connect trace http https host accept cookie authorization content-type content-length user-agent',
  sql: 'select insert update delete create alter drop truncate table index set from where union all distinct values join left right inner outer on as and or not in like between group by order limit null count sum having into asc desc',
  python: 'def class if elif else while for in range return yield pass continue break from import as try except finally raise with async await lambda true false none print and or not is global nonlocal assert del',
  bash: 'if then else elif fi for in do done while case esac function return echo printf exit local export read cd test set source sudo grep cat',
  c: 'include define if else endif for while do switch case default return break continue goto struct enum typedef void int short long float double char unsigned signed const bool size_t volatile static extern sizeof null',
  asm: 'mov lea push pop call ret cmp test nop add sub mul div and or xor shl shr inc dec int jmp je jne jnz jz jg jl ja jb syscall section global',
  log: 'debug info notice warn warning error failed failure critical fatal trace panic success',
};
const keywords = new Map(Object.entries(vocabulary).map(([language, words]) => [language, new Set(words.split(' '))]));
const aliases = new Map([['py', 'python'], ['sh', 'bash'], ['shell', 'bash'], ['assembly', 'asm']]);
const warning = /\b(?:error|failed|failure|denied|critical|fatal|panic|unauthorized|forbidden|suspicious|warn(?:ing)?)\b/i;
const lexeme = /\s+|0x[\da-f]+|\d+(?:\.\d+)?|[a-z_]\w*|\$\{?\w+\}?|[=+*/<>%!?&|^~:-]|./iy;
const header = /[\w-]+(?=:)/y;

/** Emits text, never HTML. The caller chooses how (or whether) to style it. */
export function highlightCode(source: string, language: string, suspiciousLines: readonly number[] = []): CodeLine[] {
  const name = language.trim().toLowerCase();
  const lang = aliases.get(name) ?? name;
  const words = keywords.get(lang);
  const marked = new Set(suspiciousLines);
  const comment = lang === 'sql' ? '--' : lang === 'asm' ? ';' : lang === 'c' ? '//' :
    lang === 'python' || lang === 'bash' ? '#' : '';
  const blocks = lang === 'c' || lang === 'sql';
  let inBlock = false;

  return source.split(/\r\n?|\n/).map((line, index) => {
    const lineNumber = index + 1;
    const suspicious = marked.has(lineNumber) || (lang === 'log' && warning.test(line)) ||
      (lang === 'http' && /^HTTP\/[\d.]+\s+[45]\d\d\b/i.test(line));
    const tokens: CodeToken[] = [];
    for (let i = 0; i < line.length;) {
      const start = i;
      let kind: CodeToken['kind'] = 'plain';
      const ch = line[i];
      if (!words) {
        i = line.length;
      } else if (inBlock || (blocks && line.startsWith('/*', i))) {
        const end = line.indexOf('*/', inBlock ? i : i + 2);
        inBlock = end === -1;
        i = inBlock ? line.length : end + 2;
        kind = 'comment';
      } else if (comment && line.startsWith(comment, i)) {
        i = line.length;
        kind = 'comment';
      } else if (ch === '"' || ch === "'") {
        kind = 'string';
        i++;
        while (i < line.length) {
          const c = line[i++];
          if (c === '\\' && i < line.length) i++;
          else if (c === ch) break;
        }
      } else {
        lexeme.lastIndex = header.lastIndex = i;
        const word = (lang === 'http' && !i ? header.exec(line)?.[0] : undefined) ?? lexeme.exec(line)?.[0] ?? ch;
        i += word.length;
        if (lang === 'log' && warning.test(word)) kind = 'error';
        else if (words.has(word.toLowerCase())) kind = 'keyword';
        else if (ch === '$' || (lang === 'asm' && /^(?:[er]?(?:[abcd]x|[sb]p|[sd]i)|r\d+)$/i.test(word))) kind = 'variable';
        else if (/^\d/.test(word)) kind = 'number';
        else if (/^[=+*/<>%!?&|^~:-]/.test(word)) kind = 'operator';
      }
      tokens.push({ kind, text: line.slice(start, i) });
    }
    return { lineNumber, suspicious, tokens };
  });
}

export function isSupportedCodeLanguage(language: string): boolean {
  const name = language.trim().toLowerCase();
  const lang = aliases.get(name) ?? name;
  return keywords.has(lang);
}

export type SourceBodySegment =
  | { kind: 'text'; text: string }
  | { kind: 'code'; language: string; source: string };

const SOURCE_FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})\s*([a-zA-Z0-9_-]+)?\s*$/;

/**
 * Splits raw source-page text into prose and fenced code blocks for supported languages
 * (http, log, python, sql, bash, c, asm). Unsupported fences remain intact as plain text.
 */
export function parseSourceBodySegments(body: string): SourceBodySegment[] {
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n');
  const segments: SourceBodySegment[] = [];
  let textBuf: string[] = [];

  const flushText = () => {
    if (textBuf.length === 0) return;
    const joined = textBuf.join('\n').replace(/^\n+|\n+$/g, '');
    if (joined) segments.push({ kind: 'text', text: joined });
    textBuf = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const openMatch = SOURCE_FENCE_OPEN_RE.exec(lines[i]);
    if (openMatch && openMatch[2] && isSupportedCodeLanguage(openMatch[2])) {
      const marker = openMatch[1];
      const fenceChar = marker[0];
      const fenceLen = marker.length;
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
      let closeIdx = -1;
      for (let j = i + 1; j < lines.length; j++) {
        if (closeRe.test(lines[j])) {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx !== -1) {
        flushText();
        const codeText = lines.slice(i + 1, closeIdx).join('\n').replace(/\n+$/, '');
        segments.push({
          kind: 'code',
          language: openMatch[2].trim().toLowerCase(),
          source: codeText,
        });
        i = closeIdx;
        continue;
      }
    }
    textBuf.push(lines[i]);
  }
  flushText();
  return segments;
}
