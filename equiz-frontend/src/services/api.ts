import { env } from '../config/env';

export const ADMIN_KEY_STORAGE_KEY = 'equiz_admin_key';
export const ADMIN_UNAUTHORIZED_EVENT = 'equiz:admin-unauthorized';

export function getAdminKey(): string | null {
  try {
    return sessionStorage.getItem(ADMIN_KEY_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setAdminKey(key: string): void {
  try {
    sessionStorage.setItem(ADMIN_KEY_STORAGE_KEY, key);
  } catch {
    // sessionStorage қолжетімсіз болса елемеу
  }
}

export function clearAdminKey(): void {
  try {
    sessionStorage.removeItem(ADMIN_KEY_STORAGE_KEY);
  } catch {
    // sessionStorage қолжетімсіз болса елемеу
  }
}

export class ApiError extends Error {
  status: number;
  data?: unknown;

  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export interface RequestOptions {
  headers?: HeadersInit;
  signal?: AbortSignal;
}

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

function normalizeApiPath(endpoint: string): string {
  const withSlash = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  return withSlash.startsWith('/api/') ? withSlash.slice(4) : withSlash;
}

function buildUrl(endpoint: string): string {
  const base = env.API_BASE_URL.replace(/\/+$/, '');
  const apiRoot = base.endsWith('/api') ? base : `${base}/api`;
  return `${apiRoot}${normalizeApiPath(endpoint)}`;
}

async function parseErrorMessage(res: Response): Promise<{ message: string; data?: unknown }> {
  let message = `Қате: ${res.status}`;
  let data: unknown;

  try {
    data = await res.json();
    if (data && typeof data === 'object' && 'detail' in data) {
      const detail = (data as { detail?: unknown }).detail;
      if (detail) {
        message = typeof detail === 'string' ? detail : JSON.stringify(detail);
      }
    } else if (data && typeof data === 'object' && 'message' in data) {
      const msg = (data as { message?: unknown }).message;
      if (typeof msg === 'string' && msg.trim()) {
        message = msg;
      }
    }
  } catch {
    // JSON емес қате жауабын елемеу
  }

  return { message, data };
}

async function request<T>(
  method: HttpMethod,
  endpoint: string,
  body?: unknown,
  options?: RequestOptions
): Promise<T> {
  const headers = new Headers(options?.headers);
  const apiPath = normalizeApiPath(endpoint);
  const isPublicEndpoint = apiPath.startsWith('/public/');

  if (!isPublicEndpoint && !headers.has('X-Admin-Key')) {
    const adminKey = getAdminKey();
    if (adminKey) {
      headers.set('X-Admin-Key', adminKey);
    }
  }

  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;

  let serializedBody: BodyInit | undefined;
  if (body !== undefined) {
    if (isFormData) {
      // multipart/form-data кезінде Content-Type қолмен орнатылмайды —
      // браузер boundary мәнін өзі қалыптастырады.
      headers.delete('Content-Type');
      serializedBody = body;
    } else {
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      serializedBody = JSON.stringify(body);
    }
  }

  const res = await fetch(buildUrl(endpoint), {
    method,
    headers,
    body: serializedBody,
    signal: options?.signal,
  });

  if (!res.ok) {
    if (res.status === 401 && !isPublicEndpoint) {
      clearAdminKey();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(ADMIN_UNAUTHORIZED_EVENT));
      }
    }
    const { message, data } = await parseErrorMessage(res);
    throw new ApiError(message, res.status, data);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  if (!text) {
    return undefined as T;
  }

  return JSON.parse(text) as T;
}

export const api = {
  get: <T>(endpoint: string, options?: RequestOptions): Promise<T> =>
    request<T>('GET', endpoint, undefined, options),

  post: <T>(endpoint: string, body?: unknown, options?: RequestOptions): Promise<T> =>
    request<T>('POST', endpoint, body, options),

  put: <T>(endpoint: string, body?: unknown, options?: RequestOptions): Promise<T> =>
    request<T>('PUT', endpoint, body, options),

  patch: <T>(endpoint: string, body?: unknown, options?: RequestOptions): Promise<T> =>
    request<T>('PATCH', endpoint, body, options),

  delete: <T = void>(endpoint: string, options?: RequestOptions): Promise<T> =>
    request<T>('DELETE', endpoint, undefined, options),
};
