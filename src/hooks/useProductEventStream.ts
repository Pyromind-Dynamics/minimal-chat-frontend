import { useEffect, useRef, useState } from 'react';
import {
  ProductApiError,
  getProductRequestHeaders,
  parseProductEvent,
  prepareProductRequest,
  productEventsUrl,
  type RequestOptions,
} from '../api';
import type { ProductEvent } from '../types';
import { classifyProductSequence } from '../productStreamState';

export type ConnectionState = 'connecting' | 'open' | 'closed';

interface ProductEventStreamOptions {
  conversationId: string | null;
  afterSeq: number;
  requestOptions: RequestOptions;
  onEvent: (event: ProductEvent) => void;
  onGap: () => Promise<number>;
  eventsUrl?: typeof productEventsUrl;
}

const IDLE_MS = 45_000;

export function useProductEventStream({
  conversationId,
  afterSeq,
  requestOptions,
  eventsUrl = productEventsUrl,
  onEvent,
  onGap,
}: ProductEventStreamOptions): ConnectionState {
  const [connectionState, setConnectionState] =
    useState<ConnectionState>('closed');
  const onEventRef = useRef(onEvent);
  const onGapRef = useRef(onGap);
  onEventRef.current = onEvent;
  onGapRef.current = onGap;

  useEffect(() => {
    if (!conversationId) {
      setConnectionState('closed');
      return;
    }

    let stopped = false;
    let cursor = afterSeq;
    let controller: AbortController | undefined;
    let wake: (() => void) | undefined;
    let immediate = false;
    const reconnect = () => {
      if (document.hidden || stopped) return;
      immediate = true;
      controller?.abort();
      wake?.();
    };
    document.addEventListener('visibilitychange', reconnect);
    window.addEventListener('online', reconnect);

    async function consume(): Promise<void> {
      let failures = 0;
      let resync = false;
      while (!stopped) {
        immediate = false;
        const stream = controller = new AbortController();
        let timer: number | undefined;
        const heartbeat = () => {
          window.clearTimeout(timer);
          if (!document.hidden) timer = window.setTimeout(() => stream.abort(), IDLE_MS);
        };
        try {
          setConnectionState('connecting');
          if (resync) cursor = Math.max(cursor, await onGapRef.current());
          if (stopped || stream.signal.aborted) continue;
          resync = true;
          await prepareProductRequest(requestOptions);
          if (stopped || stream.signal.aborted) continue;
          heartbeat();
          const response = await fetch(eventsUrl(conversationId!, cursor), {
            credentials: 'include',
            headers: getProductRequestHeaders(requestOptions),
            signal: stream.signal,
          });
          if (!response.ok || !response.body) {
            throw new ProductApiError(response.status, `Event stream failed: ${response.status}`);
          }
          setConnectionState('open');
          for await (const data of readSseData(response.body, () => {
            failures = 0;
            heartbeat();
          })) {
            if (stopped || stream.signal.aborted) break;
            const event = parseProductEvent(data);
            if (event.conversation_id !== conversationId) continue;
            let disposition = classifyProductSequence(cursor, event.seq);
            if (disposition === 'ignore') continue;
            if (disposition === 'gap') {
              const throughSeq = await onGapRef.current();
              if (stopped || stream.signal.aborted) break;
              cursor = Math.max(cursor, throughSeq);
              disposition = classifyProductSequence(cursor, event.seq);
              if (disposition === 'ignore') continue;
              if (disposition === 'gap') {
                throw new Error(
                  `Event sequence gap after refresh: ${cursor} -> ${event.seq}`,
                );
              }
            }
            onEventRef.current(event);
            cursor = event.seq;
          }
        } catch (error) {
          if (stopped) return;
          if (error instanceof ProductApiError && [401, 403, 404, 410].includes(error.status)) {
            setConnectionState('closed');
            return;
          }
        } finally {
          window.clearTimeout(timer);
          stream.abort();
        }
        if (stopped) return;
        setConnectionState('closed');
        if (immediate) continue;
        const backoff = Math.min(30_000, 1000 * 2 ** Math.min(5, failures++) * (0.8 + Math.random() * 0.4));
        await new Promise<void>(resolve => {
          const timeout = window.setTimeout(resolve, backoff);
          wake = () => { window.clearTimeout(timeout); resolve(); };
        });
        wake = undefined;
      }
    }

    void consume();
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', reconnect);
      window.removeEventListener('online', reconnect);
      controller?.abort();
      wake?.();
      setConnectionState('closed');
    };
  }, [afterSeq, conversationId, requestOptions, eventsUrl]);

  return connectionState;
}

async function* readSseData(
  stream: ReadableStream<Uint8Array>,
  heartbeat: () => void,
): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (value?.length) heartbeat();
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (data) yield data;
      }
      if (done) return;
    }
  } finally {
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
}
