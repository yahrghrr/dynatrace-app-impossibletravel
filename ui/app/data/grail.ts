import { queryExecutionClient, type QueryResult } from '@dynatrace-sdk/client-query';
import type { Row } from './adapters';

export interface QueryOptions {
  from?: string;
  to?: string;
  maxRecords?: number;
  signal?: AbortSignal;
}

export interface QueryAnswer {
  rows: Row[];
  /** True when the result limit was reached, so rows are missing */
  truncated: boolean;
  notes: string[];
  /** Data that Grail read, which is what a query is charged for */
  bytes?: number;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Turns an SDK error into the sentence that Grail gave, which is what helps someone fix a query. */
export function errorText(error: unknown): string {
  const body = (error as { body?: { error?: { message?: string; details?: { errorMessage?: string } } } } | undefined)?.body;
  return body?.error?.details?.errorMessage ?? body?.error?.message ?? (error instanceof Error ? error.message : String(error));
}

/** Runs with the permissions of the person who has the app open. */
export async function runDql(query: string, { from, to, maxRecords = 50_000, signal }: QueryOptions = {}): Promise<QueryAnswer> {
  const start = await queryExecutionClient.queryExecute({
    abortSignal: signal,
    body: {
      query, defaultTimeframeStart: from, defaultTimeframeEnd: to, maxResultRecords: maxRecords,
      maxResultBytes: 50_000_000, requestTimeoutMilliseconds: 20_000, fetchTimeoutSeconds: 60,
    },
  });
  let { state } = start;
  let result: QueryResult | undefined = start.result;
  const token = start.requestToken;
  const deadline = Date.now() + 120_000;
  while (!result && token && (state === 'RUNNING' || state === 'NOT_STARTED')) {
    if (Date.now() > deadline) throw new Error('The query took longer than two minutes. Choose a shorter time window.');
    await pause(300);
    const poll = await queryExecutionClient.queryPoll({ requestToken: token, requestTimeoutMilliseconds: 20_000, abortSignal: signal });
    state = poll.state;
    result = poll.result;
  }
  if (!result) throw new Error(`The query ended without a result (${state}).`);
  const rows = (result.records ?? []).filter((r): r is NonNullable<typeof r> => r !== null) as Row[];
  const notes = (result.metadata?.grail?.notifications ?? []).map((n) => n.message ?? '').filter(Boolean);
  return { rows, truncated: rows.length >= maxRecords, notes, bytes: result.metadata?.grail?.scannedBytes };
}
