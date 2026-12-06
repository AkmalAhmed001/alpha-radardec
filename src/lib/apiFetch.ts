export interface ApiFetchResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
  transientBoot?: boolean;
}

export interface ApiFetchOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
}

function isBootSplashHtml(contentType: string, bodyText: string): boolean {
  const lowerCt = contentType.toLowerCase();
  if (!lowerCt.includes('text/html') && !bodyText.trimStart().startsWith('<!doctype') && !bodyText.trimStart().startsWith('<html')) {
    return false;
  }
  const lowerBody = bodyText.toLowerCase();
  return (
    lowerBody.includes('starting server') ||
    lowerBody.includes('please wait') ||
    lowerBody.includes('<!doctype html') ||
    lowerBody.includes('<html')
  );
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

/**
 * Fetches JSON from internal `/api/*` endpoints while gracefully riding out
 * proxy startup HTML ("Starting Server..."), 502/503/504 restarts, and 429 rate limits.
 */
export async function fetchApiJson<T>(
  input: RequestInfo | URL,
  init?: RequestInit,
  options: ApiFetchOptions = {}
): Promise<ApiFetchResult<T>> {
  const maxRetries = options.maxRetries ?? 4;
  const baseDelayMs = options.baseDelayMs ?? 1200;
  const abortSignal = options.signal ?? init?.signal ?? undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (abortSignal?.aborted) {
      return { ok: false, status: 0, error: 'Request aborted' };
    }

    try {
      const headers = new Headers(init?.headers);
      if (!headers.has('Accept')) {
        headers.set('Accept', 'application/json');
      }

      const response = await fetch(input, { ...init, headers });
      const contentType = response.headers.get('content-type') || '';

      if (response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504) {
        if (attempt < maxRetries) {
          await sleep(baseDelayMs * (attempt + 1), abortSignal);
          continue;
        }
        return {
          ok: false,
          status: response.status,
          error: `Server temporarily unavailable (${response.status})`,
          transientBoot: response.status !== 429,
        };
      }

      if (!contentType.includes('application/json')) {
        const text = await response.text().catch(() => '');
        const isBoot = isBootSplashHtml(contentType, text);
        if (isBoot && attempt < maxRetries) {
          await sleep(baseDelayMs * (attempt + 1), abortSignal);
          continue;
        }
        return {
          ok: false,
          status: response.status,
          error: isBoot
            ? 'Server is still starting up'
            : `Expected JSON response, got ${contentType || 'unknown'}`,
          transientBoot: isBoot,
        };
      }

      const json = await response.json();
      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          error: (json && typeof json === 'object' && 'error' in json && String(json.error)) || response.statusText || `HTTP ${response.status}`,
        };
      }

      return { ok: true, status: response.status, data: json as T };
    } catch (err: any) {
      if (abortSignal?.aborted) {
        return { ok: false, status: 0, error: 'Request aborted' };
      }
      if (attempt < maxRetries) {
        await sleep(baseDelayMs * (attempt + 1), abortSignal);
        continue;
      }
      return {
        ok: false,
        status: 0,
        error: err instanceof Error ? err.message : 'Network error',
        transientBoot: true,
      };
    }
  }

  return { ok: false, status: 0, error: 'Server is still starting up', transientBoot: true };
}
