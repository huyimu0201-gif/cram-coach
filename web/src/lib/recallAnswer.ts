/** Accept common printed variants without evaluating input or discarding case. */
function mathKey(raw: string) {
  const text = raw
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+/g, s => '^' + s.normalize('NFKC').replace(/−/g, '-'))
    .replace(/[₀₁₂₃₄₅₆₇₈₉]+/g, s => '_' + s.normalize('NFKC'))
    .normalize('NFKC').trim()
    .replace(/^\${1,2}|\${1,2}$/g, '')
    .replace(/\\(?:left|right|[,;!]|[()[\]])/g, '')
    .replace(/\\times|\\cdot|[×·⋅]/g, '*')
    .replace(/÷/g, '/').replace(/−/g, '-')
    .replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/≠/g, '!=')
    .replace(/([_^])\{([A-Za-z]|\d+)\}/g, '$1$2')
    .replace(/\\[dt]?frac\{([A-Za-z]|\d+)\}\{([A-Za-z]|\d+)\}/g, '$1/$2');
  if (/\d\s+\d/.test(text)) return null;
  const compact = text.replace(/\s+/g, '');
  if (!/^[A-Za-zΑ-ω0-9.+*/^_()=<>!-]+$/.test(compact)) return null;
  return compact.replace(/([A-Za-zΑ-ω0-9)])\*(?=[A-Za-zΑ-ω(])/g, '$1');
}

function plainKey(text: string) {
  return text.normalize('NFC').trim().replace(/\s+/g, ' ')
    .replace(/([\u3400-\u9fff\u3040-\u30ff]) | (?=[\u3400-\u9fff\u3040-\u30ff])/g, '$1');
}

export function equivalentAnswer(expected: string, response: string) {
  if (!expected.trim() || !response.trim()) return false;
  if (plainKey(expected) === plainKey(response)) return true;
  if (!/[=＝+*×·⋅÷/^<>²³₀-₉\\]/.test(expected + response)) return false;
  const key = mathKey(expected);
  return key !== null && key === mathKey(response);
}

/** Only objective responses can be checked offline. Prose still requires a
 * deliberate self-rating after submitting the learner's own answer. */
export function pocketEvidence(target: string | undefined, response: string) {
  const peeked = !response.trim();
  const choice = target && /^[A-H]$/.test(target.trim());
  const score = peeked ? 0 : !target ? undefined : Number(equivalentAnswer(
    target, choice ? response.trim().toUpperCase() : response,
  ));
  return { peeked, score };
}
