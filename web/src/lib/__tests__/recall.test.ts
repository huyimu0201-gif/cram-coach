import { describe, expect, it } from 'bun:test';
import { buildClozeDeck, scoreCloze } from '../clozeEngine';
import { equivalentAnswer, pocketEvidence } from '../recallAnswer';
import { createRecallClock } from '../recallClock';

describe('recall scoring', () => {
  it('locks mobile evidence before revealing any answer', () => {
    expect(pocketEvidence('F=m*a', 'F=ma')).toEqual({ peeked: false, score: 1 });
    expect(pocketEvidence('F=m*a', 'F=m/a')).toEqual({ peeked: false, score: 0 });
    expect(pocketEvidence('A', ' a ')).toEqual({ peeked: false, score: 1 });
    expect(pocketEvidence('B', '   ')).toEqual({ peeked: true, score: 0 });
    expect(pocketEvidence(undefined, '')).toEqual({ peeked: true, score: 0 });
    expect(pocketEvidence(undefined, 'prose')).toEqual({ peeked: false, score: undefined });
  });

  it('accepts only typographically equivalent formulas and whitespace', () => {
    for (const given of ['F=ma', 'Ｆ ＝ ｍ × ａ', '$F=m\\cdot a$', 'F = m a', 'F=m ⋅ a']) {
      expect(equivalentAnswer('F=m*a', given)).toBe(true);
    }
    expect(equivalentAnswer('E=mc^{2}', 'E = m*c²')).toBe(true);
    expect(equivalentAnswer('v=\\frac{s}{t}', 'v = s / t')).toBe(true);
    expect(equivalentAnswer('一段文字', ' 一 段 \n文 字')).toBe(true);
    expect(equivalentAnswer('two words', 'two\n  words')).toBe(true);
    for (const given of ['f=ma', 'F=m/a', 'F=m+a', 'F=ma+1', 'F=mA', 'F=-ma', '']) {
      expect(equivalentAnswer('F=m*a', given)).toBe(false);
    }
    expect(equivalentAnswer('2*3', '23')).toBe(false);
    expect(equivalentAnswer('E=mc²', 'E=mc2')).toBe(false);
    expect(equivalentAnswer('E=12', 'E=1 2')).toBe(false);
    expect(equivalentAnswer('two words', 'twowords')).toBe(false);
  });

  it('uses complete plain equations and preserves every blank', () => {
    const [item] = buildClozeDeck([{ id: 4, front: '公式', back: 'F=m*a；E = mc²；甲；乙；丙；丁' }]);
    expect(item.answers).toEqual(['F=m*a', 'E = mc²', '甲', '乙', '丙', '丁']);
    expect(scoreCloze(item, ['F = ma', 'E=mc^2', '甲', '乙', '丙', '丁']).score).toBe(100);
    expect(scoreCloze(item, ['F = m/a', 'E=mc^2']).correct).toBe(1);
  });

  it('hides repeated solutions and excludes instructions from transferred cards', () => {
    const [item] = buildClozeDeck([{
      id: 7, card_type: 'transfer',
      front: 'F=ma\n求力的公式\n回忆 $F=m\\cdot a$',
      back: '先写出两个情境中的对应条件，再用原页依据逐项检验改变后的推论。\n原页依据：F = m * a',
    }], 'stem_formula');
    expect(item.answers).toEqual(['F = m * a']);
    expect(item.prompt).toContain('求力的公式');
    expect(item.prompt).not.toContain('F');
    expect(scoreCloze(item, ['F=ma']).perfect).toBe(true);
    const [other] = buildClozeDeck([{
      id: 8, front: '说明光速的性质', back: '恒定量是光速。光速的符号是 **c**',
    }], 'domain_anchor');
    expect(other.answers).toEqual(['光速', 'c']);
    expect(JSON.stringify([other.prompt, other.fragments])).not.toContain('光速');
  });
});

it('times solving across steps, excluding hidden tabs and post-reveal reading', () => {
  let now = 100;
  const timer = createRecallClock(() => now);
  timer.resume();
  now += 300;
  timer.resume();
  now += 600;
  timer.pause();
  now += 50_000;
  timer.resume();
  now += 100;
  timer.pause();
  now += 3_000;
  expect(timer.milliseconds()).toBe(1000);
  timer.reset();
  expect(timer.milliseconds()).toBe(0);
});
