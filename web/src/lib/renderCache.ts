// Hash hits are always verified against the source (including renderer options).
export function contentHash(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

export function createRenderCache<T>(capacity = 128, maxChars = 256_000) {
  const entries = new Map<number, { source: string; value: T }>();
  let chars = 0;
  function remove(key: number) {
    chars -= entries.get(key)?.source.length ?? 0;
    entries.delete(key);
  }
  return {
    get size() { return entries.size; },
    clear() { entries.clear(); chars = 0; },
    read(source: string, build: () => T): T {
      if (source.length > maxChars || capacity < 1) return build();
      const key = contentHash(source);
      const old = entries.get(key);
      const value = old?.source === source ? old.value : build();
      remove(key);
      entries.set(key, { source, value });
      chars += source.length;
      while (entries.size > capacity || chars > maxChars) remove(entries.keys().next().value!);
      return value;
    },
  };
}

// Only commit blank-line boundaries outside fenced code and display math.
// Consumers can replay or replace a stream without reusing an invalid prefix.
export function createBlockStream() {
  let previous = '';
  let stable: string[] = [];
  let offset = 0;
  return (source: string) => {
    if (!source.startsWith(previous)) {
      stable = [];
      offset = 0;
    }
    previous = source;
    let fence = '';
    let math = false;
    let i = offset;
    while (i < source.length) {
      const newline = source.indexOf('\n', i);
      if (newline === -1) break;
      const line = source.slice(i, newline);
      i = newline + 1;
      if (fence) {
        if (line.trim().startsWith(fence) && /^(?:`+|~+)$/.test(line.trim())) fence = '';
        continue;
      }
      fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? '';
      if (fence) { math = false; continue; }
      if ((line.match(/(?<!\\)\$\$/g)?.length ?? 0) % 2) math = !math;
      if (!math && !line.trim()) {
        const chunk = source.slice(offset, i);
        if (chunk.trim()) stable.push(chunk);
        offset = i;
      }
    }
    return { completed: stable.slice(), tail: source.slice(offset) };
  };
}
