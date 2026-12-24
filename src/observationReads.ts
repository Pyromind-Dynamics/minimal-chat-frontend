interface PendingRead<T> {
  controller: AbortController;
  promise: Promise<T>;
  consumers: number;
}

// Use the caller's stable request options as the boundary, without serializing credentials.
export function createObservationReads<T>(ttl = 0, reusable: (value: T) => boolean = () => true) {
  const pending = new WeakMap<object, Map<string, PendingRead<T>>>();
  const recent = new WeakMap<object, Map<string, { value: T; expires: number }>>();

  function peek(scope: object, key: string): T | undefined {
    const entry = recent.get(scope)?.get(key);
    return entry && entry.expires > Date.now() ? entry.value : undefined;
  }

  function read(scope: object, key: string, request: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    let group = pending.get(scope);
    if (!group) { group = new Map(); pending.set(scope, group); }
    let entry = group.get(key);
    if (!entry || entry.controller.signal.aborted) {
      const controller = new AbortController();
      const promise = request(controller.signal).then(value => {
        if (ttl && !controller.signal.aborted && reusable(value)) {
          let cache = recent.get(scope);
          if (!cache) { cache = new Map(); recent.set(scope, cache); }
          if (cache.size >= 16 && !cache.has(key)) cache.delete(cache.keys().next().value!);
          cache.set(key, { value, expires: Date.now() + ttl });
        } else if (!controller.signal.aborted) recent.get(scope)?.delete(key);
        return value;
      }).catch(error => {
        if (!controller.signal.aborted) recent.get(scope)?.delete(key);
        throw error;
      }).finally(() => {
        if (group.get(key)?.controller === controller) group.delete(key);
      });
      entry = { controller, promise, consumers: 0 };
      group.set(key, entry);
    }
    const current = entry;
    current.consumers++;
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        if (--current.consumers === 0) current.controller.abort();
        reject(signal?.reason);
      };
      signal?.addEventListener('abort', abort, { once: true });
      current.promise.then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort));
    });
  }

  return { peek, read };
}
