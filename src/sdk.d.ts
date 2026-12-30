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
export type StepStatus = 'passed' | 'failed' | 'skipped' | 'not_run';
export interface CheckResult { label: string; passed: boolean; op?: string; actual?: unknown; expected?: unknown; message?: string }
export interface StepResult { name: string; type: string; status: StepStatus; durationMs?: number; message?: string; checks?: CheckResult[]; saved?: Record<string, unknown>; request?: { method: string; url: string; headers?: Record<string, string>; body?: string | null }; response?: { status: number; headers: Record<string, string>; body: string | null; timeMs: number }; children?: StepResult[]; [key: string]: unknown }
export interface TestResult { id: string; name: string; suite: string; row: string | null; status: 'passed' | 'failed' | 'not_run' | 'canceled'; message: string | null; durationMs: number; steps: StepResult[]; cleanup: StepResult[] }
export interface TestRun { id: string; status: 'passed' | 'failed' | 'canceled'; passed: number; failed: number; total: number; durationMs: number; environment: string | null; results: TestResult[] }
/** A test in the words of sidegate.yaml, see docs/testing.md. */
export interface TestDefinition { name: string; variables?: Record<string, unknown>; data?: Record<string, unknown>[]; timeout?: string; retries?: number; steps: Record<string, unknown>[]; cleanup?: Record<string, unknown>[]; [key: string]: unknown }
export interface RunOptions { environment?: string; variables?: Record<string, unknown>; bail?: boolean }
export class TestRunError extends Error { run: TestRun }
export interface Sidegate {
  readonly url: string;
  mock(route?: Route & { slug?: string; routes?: Route[] }): Promise<Endpoint>;
  webhook(options?: Record<string, unknown> & { name?: string; slug?: string }): Promise<Endpoint>;
  import(document: string | object, options?: { name?: string; slug?: string; routes?: string[] }): Promise<Endpoint>;
  pack(id: 'pix' | 'llm' | 'flaky'): Promise<Record<string, Endpoint>>;
  apply(file: string, variables?: Record<string, string>): Promise<Sidegate>;
  endpoint(slug: string): Endpoint | null;
  simulate(options: ProviderEvent & { endpointId?: string; target?: string; copies?: number; duplicates?: number; shuffle?: boolean; concurrency?: number; retries?: number; retryDelayMs?: number; badSignatures?: number }): Promise<{ events: number; delivered: number; sends: number; retried: number; signed: boolean; badSignaturesAccepted: number }>;
  /** Runs one test. Rejects with TestRunError when it fails. */
  test(definition: TestDefinition, options?: RunOptions): Promise<TestRun>;
  /** Runs stored tests, all of them when nothing is chosen. */
  runTests(options?: RunOptions & { names?: string[]; suites?: string[]; tags?: string[]; workflow?: string; nodeIds?: string[] }): Promise<TestRun>;
  stop(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}
export function startSidegate(options?: Record<string, unknown>): Promise<Sidegate>;
