import { expect, test } from 'bun:test';
import { contentHash, createBlockStream, createRenderCache } from '../renderCache';

test('cached values survive hits, evict LRU, respect source budget', () => {
  const cache = createRenderCache<object>(2, 5);
  const read = (key: string) => cache.read(key, () => ({}));
  const a = read('a'), b = read('b');
  expect(read('a')).toBe(a);
  read('c');
  expect(read('b')).not.toBe(b);
  read('12345');
  expect(cache.size).toBe(1);
  expect(read('123456')).not.toBe(read('123456'));
  cache.clear();
  expect(cache.size).toBe(0);
});

test('a hash collision cannot reuse unrelated content', () => {
  expect(contentHash('costarring')).toBe(contentHash('liquid'));
  const cache = createRenderCache<string>();
  cache.read('costarring', () => 'first');
  expect(cache.read('liquid', () => 'second')).toBe('second');
});

test('stream freezes paragraphs but keeps blank lines inside code and math', () => {
  const split = createBlockStream();
  const prefix = '# A\n\n';
  const code = '```js\nlet a;\n\n';
  const math = '$$\na\n\nb';
  const first = split(prefix + code);
  expect(first).toEqual({ completed: [prefix], tail: code });
  const stableCode = code + '```\n\n';
  expect(split(prefix + stableCode + math)).toEqual({ completed: [prefix, stableCode], tail: math });
  const complete = math + '\n$$\n\n';
  expect(split(prefix + stableCode + complete + 'tail')).toEqual({ completed: [prefix, stableCode, complete], tail: 'tail' });
  expect(first.completed).toEqual([prefix]);
  expect(split('reset')).toEqual({ completed: [], tail: 'reset' });
});

test('appending 100 tokens parses only the uncommitted tail', () => {
  const split = createBlockStream();
  const cache = createRenderCache<string>();
  let parses = 0;
  for (let i = 1; i <= 100; i++) {
    const { completed, tail } = split('intro\n\n### details\n\n' + 'a'.repeat(i));
    for (const block of completed) cache.read(block, () => { parses++; return block; });
    expect(tail.length).toBe(i);
  }
  expect(parses).toBe(2);
});
