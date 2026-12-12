import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContextStore {
  requestId: string;
  correlationId: string;
  traceparent?: string;
  accountId?: string;
  authFailureRecorded?: boolean;
}

const requestContextStorage = new AsyncLocalStorage<RequestContextStore>();

export function runWithRequestContext<T>(
  store: RequestContextStore,
  fn: () => T,
): T {
  return requestContextStorage.run(store, fn);
}

export function getRequestContext(): RequestContextStore | undefined {
  return requestContextStorage.getStore();
}

export function setRequestContextAccountId(accountId: string): void {
  const store = requestContextStorage.getStore();
  if (store) {
    store.accountId = accountId;
  }
}

export function markAuthFailureRecorded(): void {
  const store = requestContextStorage.getStore();
  if (store) {
    store.authFailureRecorded = true;
  }
}
