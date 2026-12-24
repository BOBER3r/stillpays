// Plain HTTP helpers for testnet. They do not use any Stellar SDK, so they can act as the referee.
export const RPC_URL = 'https://soroban-testnet.stellar.org';
export const HORIZON_URL = 'https://horizon-testnet.stellar.org';
export const PASSPHRASE = 'Test SDF Network ; September 2015';

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The network or its limits got in the way. It says nothing about the SDK. */
export class NetworkProblem extends Error {
  override name = 'NetworkProblem';
}

const NETWORK_ERROR = /NetworkProblem|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|network error|timed? ?out|status code (429|5\d\d)|too many requests/i;

export function isNetworkError(error: unknown): boolean {
  const e = error as { name?: string; message?: string; code?: string; cause?: { code?: string } };
  return NETWORK_ERROR.test([e?.name, e?.message, e?.code, e?.cause?.code].join(' '));
}

export async function rawRpc(method: string, params?: object): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await response.json()) as { result?: unknown; error?: { message: string } };
      if (body.error) throw new Error(body.error.message);
      return body.result;
    } catch (error) {
      if (attempt === 3) throw new NetworkProblem(`testnet RPC ${method}: ${(error as Error).message}`);
      await sleep(1000 * (attempt + 1));
    }
  }
}

/** Waits until testnet itself reports the outcome of a transaction. */
export async function outcome(hash: string): Promise<{ status: 'SUCCESS' | 'FAILED'; ledger: number }> {
  for (let i = 0; i < 40; i++) {
    const { status, ledger } = await rawRpc('getTransaction', { hash });
    if (status === 'SUCCESS' || status === 'FAILED') return { status, ledger };
    await sleep(1000);
  }
  throw new NetworkProblem(`transaction ${hash} was not included within 40 seconds`);
}

/** Gives a new account 10,000 test XLM. */
export async function fund(publicKey: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await fetch(`https://friendbot.stellar.org/?addr=${publicKey}`).catch(() => undefined);
    if (response?.ok) return;
    await sleep(1500 * (attempt + 1));
  }
  throw new NetworkProblem('friendbot, the testnet faucet, did not fund a test account');
}
