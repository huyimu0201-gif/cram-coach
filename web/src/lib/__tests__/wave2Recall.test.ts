import { expect, test } from 'bun:test';
import { buildClozeDeck, reviewPresentation, scoreCloze } from '../clozeEngine';
import type { SrsCard } from '../types';

test('review choice retests align question, answer and cloze without exposing analysis', () => {
  const options = 'A. 5\nB. 12\nC. 23';
  const original = {
    id: 8, question_id: 5, tier: 'T0', card_type: 'question',
    front: '挑出正确的数\n' + options, back: 'B\n解析：6+6 等于 12。', recall_target: 'B',
    choice_retest: { qid: 5, options, closed_book_passes: 1, retest_at: new Date(5000).toISOString() },
  } as SrsCard;
  expect(reviewPresentation(original, 4999)).toBe(original);
  const card = reviewPresentation(original, 5000);
  expect(card.recall_target).not.toBe('B');
  expect(card.front).toContain(card.recall_target + '. 12');
  expect(card.back).toStartWith(card.recall_target + '\n');
  expect(original.back).toStartWith('B\n');
  const [test] = buildClozeDeck([card]);
  expect(test.answers).toEqual([card.recall_target!]);
  expect(test.prompt).not.toContain('解析');
  expect(test.prompt).toContain(card.recall_target + '. 12');
  expect(test.fragments).toEqual([{ kind: 'blank', index: 0 }]);
  expect(scoreCloze(test, ['12']).perfect).toBe(false);
  expect(scoreCloze(test, [card.recall_target!]).perfect).toBe(true);
  expect(buildClozeDeck([{ ...original, recall_target: null, back: '请对照原页人工核对。' }])).toEqual([]);
});
