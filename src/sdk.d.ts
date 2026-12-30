/// <reference lib="esnext.disposable" />
export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' | 'QUERY';
export interface Condition { field: 'header' | 'body' | 'query' | 'method' | 'path'; key?: string; op?: string; value?: string }
export interface Criteria { method?: Method; path?: string; status?: number; outcome?: string; signature?: 'valid' | 'invalid' | 'skipped'; where?: Condition[] }
export interface Answer { name?: string; status?: number; body?: unknown; headers?: Record<string, string>; contentType?: string; delay?: number; behavior?: Record<string, unknown> }
export interface Route extends Answer { method?: Method; methods?: Method[]; path?: string; pathMode?: 'exact' | 'prefix'; mode?: 'single' | 'sequence'; selection?: { onEnd?: 'repeat' | 'stay' | 'default'; key?: string; random?: boolean }; scenarios?: Answer[] }
export interface CapturedRequest { id: string; seq: number; method: string; path: string; headers: Record<string, string>; query: Record<string, unknown>; body: string | null; status: number; signature: string | null; [key: string]: unknown }
export interface ProviderEvent { provider?: string; type?: string; body?: string; headers?: Record<string, string>; secret?: string; sign?: boolean }
export class VerificationError extends Error { result: unknown }
export interface Endpoint {
  readonly id: string; readonly slug: string; readonly url: string;
  requests(filter?: Record<string, unknown>): Promise<CapturedRequest[]>;
  verify(criteria?: Criteria, expected?: { exactly?: number; atLeast?: number; atMost?: number }): Promise<{ passed: true; matched: number }>;
  waitFor(criteria?: Criteria, options?: { timeoutMs?: number; afterSeq?: number }): Promise<CapturedRequest>;
  route(route: Route): Promise<unknown>;
  update(patch: Record<string, unknown>): Promise<unknown>;
  send(event?: ProviderEvent): Promise<{ ok: boolean; status: number | null; requestId: string | null }>;
  failNext(times?: number): Promise<unknown>;
  reset(): Promise<unknown>;
}
export interface Sidegate {
  readonly url: string;
  mock(route?: Route & { slug?: string; routes?: Route[] }): Promise<Endpoint>;
  webhook(options?: Record<string, unknown> & { name?: string; slug?: string }): Promise<Endpoint>;
  import(document: string | object, options?: { name?: string; slug?: string; routes?: string[] }): Promise<Endpoint>;
  pack(id: 'pix' | 'llm' | 'flaky'): Promise<Record<string, Endpoint>>;
  apply(file: string, variables?: Record<string, string>): Promise<Sidegate>;
  endpoint(slug: string): Endpoint | null;
  simulate(options: ProviderEvent & { endpointId?: string; target?: string; copies?: number; duplicates?: number; shuffle?: boolean; concurrency?: number; retries?: number; retryDelayMs?: number; badSignatures?: number }): Promise<{ events: number; delivered: number; sends: number; retried: number; badSignaturesAccepted: number }>;
  stop(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}
export function startSidegate(options?: Record<string, unknown>): Promise<Sidegate>;
