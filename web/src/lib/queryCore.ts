type Entry = { data: unknown; at: number };
export class QueryCache {
  private values = new Map<string, Entry>();
  private flights = new Map<string, Promise<unknown>>();
  constructor(private limit = 32, private fresh = 1500, private ttl = 15000) {}

  peek<T>(key: string) {
    const item = this.values.get(key);
    if (!item) return;
    const age = Date.now() - item.at;
    this.values.delete(key);
    if (age >= this.ttl || age < 0) return;
    this.values.set(key, item);
    return { data: item.data as T, stale: age >= this.fresh, token: item };
  }

  invalidate(prefix = '') {
    for (const table of [this.values, this.flights]) {
      for (const key of table.keys()) if (key.startsWith(prefix)) table.delete(key);
    }
  }

  load<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const pending = this.flights.get(key);
    if (pending) return pending as Promise<T>;
    const task = loader().then(data => {
      if (this.flights.get(key) === task) {
        this.values.delete(key);
        this.values.set(key, { at: Date.now(), data });
        if (this.values.size > this.limit) this.values.delete(this.values.keys().next().value!);
      }
      return data;
    }).finally(() => {
      if (this.flights.get(key) === task) this.flights.delete(key);
    });
    this.flights.set(key, task);
    return task;
  }

  swr<T>(key: string, loader: () => Promise<T>, refresh?: (data: T) => void,
         onError?: (error: unknown) => void): Promise<T> {
    const hit = this.peek<T>(key);
    if (!hit || (hit.stale && !refresh)) return this.load(key, loader);
    if (hit.stale) {
      void this.load(key, loader).then(data => {
        if (Object.is(this.values.get(key)?.data, data) && this.values.has(key)) refresh?.(data);
      }).catch(error => onError?.(error));
    }
    return Promise.resolve(hit.data);
  }
}

