import { describe, expect, it } from 'bun:test';
import { computeWeightedChecklist, prepareRetest, scoreChecklist, shuffleOptions, splitScoringPoints } from '../antiFakeMastery';

describe('T0 retest', () => {
  const item = { qid: 42, closed_book_passes: 1, retest_at: '2030-01-02T00:00:00Z' };
  const now = Date.parse(item.retest_at);
  const raw = 'A. 甲\nB. 乙\nC. 丙\nD. 丁';

  it('reproduces a derangement and inverse even with duplicate option text', () => {
    const values = Object.freeze(['one', 'two', 'one', 'four']);
    const permutations = new Set<string>();
    let valid = true;
    for (let seed = 0; seed < 100; seed++) {
      const { options, displayToOriginal, originalToDisplay } = shuffleOptions(values, seed);
      permutations.add(displayToOriginal.join());
      valid &&= options.every((value, i) =>
        displayToOriginal[i] !== i && values[displayToOriginal[i]] === value &&
        originalToDisplay[displayToOriginal[i]] === i);
    }
    expect(valid).toBe(true);
    expect(permutations.size).toBeGreaterThan(1);
    expect(shuffleOptions(values, 'repeat')).toEqual(shuffleOptions(values, 'repeat'));
  });

  it('respects the server retest deadline including midnight boundaries', () => {
    for (const rec of [null, { ...item, closed_book_passes: 0 }, { ...item, retest_at: 'bad' }]) {
      expect(prepareRetest(raw, rec, now).options).toBe(raw);
    }
    expect(prepareRetest(raw, item, now - 1).options).toBe(raw);
    const result = prepareRetest(raw, item, now);
    expect(result.options).not.toBe(raw);
    expect(result.options).toBe(prepareRetest(raw, item, now + 1).options);
    for (const [i, line] of result.options.split('\n').entries()) {
      const label = 'ABCD'[i];
      expect(line).toBe(label + '. ' + '甲乙丙丁'[result.displayToOriginal[i]]);
      expect(result.toDisplay(result.toOriginal(label))).toBe(label);
    }
    expect(result.toDisplay(result.toOriginal('a，c'))).toBe('AC');
    expect(result.toOriginal('过程\n答案：Ａ。')).toBe('过程\n答案：' + result.toOriginal('A'));
    for (const prefix of ['✓ ', '✗ 修正为 ', '✗ Use ', 'Use ', '']) {
      expect(result.toDisplay(prefix + 'A (A.pdf p.12)')).toBe(prefix + result.toDisplay('A') + ' (A.pdf p.12)');
    }
    expect(result.toOriginal('A because...')).toBe('A because...');
    expect(result.toOriginal('H')).toBe('H');
  });

  it('handles table imports without guessing malformed or relative labels', () => {
    expect(prepareRetest('A、甲 B、乙', item, now).options).toBe('A、乙 B、甲');
    for (const options of ['', 'A. 甲\nC. 丙', 'A. 甲\nB. 以上皆是', 'A. 甲 B. ']) {
      expect(prepareRetest(options, item, now).options).toBe(options);
    }
  });
});

describe('closed-book checklist', () => {
  it('counts each real point once and flags a missed core point', () => {
    const points = splitScoringPoints('①定义 ②核心条件 ③推导 ④结论');
    expect(points).toHaveLength(4);
    expect(scoreChecklist(points, [0, 2, 3, 3, 99], 12)).toMatchObject({
      hits: 3, score: 9, rate: 0.75, perfect: false, redCard: true, missedCore: [points[1]],
    });
    expect(scoreChecklist(points, new Set([0, 1, 2, 3]))).toMatchObject({ score: 100, perfect: true, redCard: false });
  });
  it('preserves all facts and never invents a core point or treats missing content as mastered', () => {
    const points = splitScoringPoints('定义；前提；推导；应用；例子；核心结论');
    expect(points).toHaveLength(6);
    expect(points.filter(p => p.core).map(p => p.text)).toEqual(['核心结论']);
    expect(points.at(-1)?.text).toContain('核心结论');
    expect(splitScoringPoints('第一，第二，第三')).toHaveLength(3);
    expect(splitScoringPoints('1.定义 2.公式 3.结论').map(p => p.text)).toEqual(['定义', '公式', '结论']);
    expect(splitScoringPoints('f(x) = 3.14 * (x + 2)')[0].text).toBe('f(x) = 3.14 * (x + 2)');
    expect(splitScoringPoints('a - b * c')).toEqual([{ id: 0, text: 'a - b * c', core: false }]);
    expect(splitScoringPoints('a；b；c；d；e；f；g；h').every(p => !p.core)).toBe(true);
    expect(splitScoringPoints('f(x, y) = x + y')).toHaveLength(1);
    expect(scoreChecklist([], []).perfect).toBe(false);
  });

  it('computes explicit weighted scores for 2/3/5 rubric points and falls back cleanly', () => {
    const pts = splitScoringPoints('GET（2分）；/guide（3分）；bulletin.example（5分）');
    expect(pts).toHaveLength(3);
    expect(computeWeightedChecklist(pts, [0])).toEqual({
      hasWeights: true,
      earnedWeight: 2,
      totalWeight: 10,
      weightedPct: 20,
    });
    expect(computeWeightedChecklist(pts, [0, 1])).toEqual({
      hasWeights: true,
      earnedWeight: 5,
      totalWeight: 10,
      weightedPct: 50,
    });
    expect(computeWeightedChecklist(pts, [0, 1, 2])).toEqual({
      hasWeights: true,
      earnedWeight: 10,
      totalWeight: 10,
      weightedPct: 100,
    });
    const unweighted = splitScoringPoints('定义；条件；结论');
    expect(computeWeightedChecklist(unweighted, [0]).hasWeights).toBe(false);
  });
});
