import { describe, expect, test, vi } from 'vitest';
import worker from '../api/worker.js';
import { RelayerWalletDO } from '../api/relayer-wallet-do.js';
import type { Env } from '../api/types.js';

const addresses = {
  jpyc: '0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29' as const,
  executor: '0x1111111111111111111111111111111111111111' as const,
  relayer: '0x2222222222222222222222222222222222222222' as const,
  treasury: '0x3333333333333333333333333333333333333333' as const,
};

type StoredQuote = Record<string, unknown>;

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function makeD1() {
  const quotes = new Map<string, StoredQuote>();
  const requests = new Map<string, StoredQuote>();
  const db = {
    prepare: vi.fn((sql: string) => ({
      bind: (...args: unknown[]) => ({
        first: vi.fn(async () => {
          if (sql.includes('FROM quotes')) return quotes.get(args[0] as string) ?? null;
          if (sql.includes('FROM requests')) return requests.get(args[0] as string) ?? null;
          return null;
        }),
        run: vi.fn(async () => {
          if (sql.startsWith('INSERT INTO quotes')) {
            quotes.set(args[0] as string, {
              quote_id: args[0],
              owner: args[1],
              recipient: args[2],
              amount: args[3],
              fee: args[4],
              nonce: args[5],
              deadline: args[6],
              expires_at: args[7],
            });
          }
          if (sql.startsWith('INSERT INTO requests')) {
            requests.set(args[0] as string, {
              request_id: args[0],
              quote_id: args[1],
              status: args[2],
            });
          }
          if (sql.startsWith('UPDATE requests')) {
            const request = requests.get(args[1] as string);
            if (request) request.status = args[0];
          }
          return { success: true };
        }),
      }),
    })),
    dump: () => ({ quotes, requests }),
  };
  return db;
}

function makeEnv(overrides: Partial<Env> = {}) {
  const db = makeD1();
  const txSender = { fetch: vi.fn(async () => jsonResponse({ transactionHash: '0xabc123' })) };
  const namespace = {
    idFromName: vi.fn((name: string) => ({ name })),
    get: vi.fn(() => txSender),
  };
  const queue = { send: vi.fn(async () => undefined) };
  const publicClient = {
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
      if (functionName === 'name') return 'JPY Coin';
      if (functionName === 'nonces') return 7n;
      throw new Error(`unexpected readContract ${functionName}`);
    }),
  };
  const env = {
    JPYC_ADDRESS: addresses.jpyc,
    EXECUTOR_ADDRESS: addresses.executor,
    RELAYER_ADDRESS: addresses.relayer,
    TREASURY_ADDRESS: addresses.treasury,
    POLYGON_RPC_URL: 'https://polygon.example/rpc',
    RELAYER_PRIVATE_KEY: '0x' + '11'.repeat(32),
    GAS_SPONSOR_DB: db,
    RELAYER_WALLET: namespace,
    GAS_SPONSOR_QUEUE: queue,
    publicClient,
    now: () => 1_800_000_000_000,
    ...overrides,
  } as unknown as Env & { GAS_SPONSOR_DB: ReturnType<typeof makeD1>; publicClient: typeof publicClient };
  return { env, db, namespace, txSender, queue, publicClient };
}

describe('Cloudflare gas sponsor Worker API', () => {
  test('quotes a launch-sponsored fee=0 permit request and persists it to D1', async () => {
    const { env, db } = makeEnv();
    const response = await worker.fetch(
      new Request('https://gas.example/v1/polygon/jpyc/gasless-transfer/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          owner: '0x4444444444444444444444444444444444444444',
          to: '0x5555555555555555555555555555555555555555',
          amount: '1000000000000000000000',
        }),
      }),
      env,
    );

    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, any>;
    expect(body.fee).toBe('0');
    expect(body.totalDeducted).toBe('1000000000000000000000');
    expect(body.nativeGasRequired).toBe('0');
    expect(body.permitTypedData.domain.chainId).toBe(137);
    expect(body.permitTypedData.domain.verifyingContract).toBe(addresses.jpyc);
    expect(body.permitTypedData.message.spender).toBe(addresses.executor);
    expect(body.feePolicy.type).toBe('sponsored_campaign');
    expect(db.dump().quotes.has(body.quoteId)).toBe(true);
  });

  test('submit creates a queued request and enqueues asynchronous tx processing', async () => {
    const { env, queue } = makeEnv();
    const quote = await worker.fetch(new Request('https://gas.example/v1/polygon/jpyc/gasless-transfer/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        owner: '0x4444444444444444444444444444444444444444',
        to: '0x5555555555555555555555555555555555555555',
        amount: '1000',
        fee: '3',
      }),
    }), env);
    const quoteBody = await quote.json() as Record<string, any>;

    const submit = await worker.fetch(new Request('https://gas.example/v1/polygon/jpyc/gasless-transfer/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        quoteId: quoteBody.quoteId,
        signature: { v: 27, r: '0x' + '11'.repeat(32), s: '0x' + '22'.repeat(32) },
      }),
    }), env);

    expect(submit.status).toBe(202);
    const body = await submit.json() as Record<string, any>;
    expect(body.status).toBe('queued');
    expect(body.requestId).toMatch(/^req_/);
    expect(queue.send).toHaveBeenCalledWith(expect.objectContaining({ requestId: body.requestId, quoteId: quoteBody.quoteId }));
  });

  test('queue consumer sends tx through the relayer Durable Object', async () => {
    const { env, namespace } = makeEnv();
    await worker.queue(
      {
        messages: [{ body: {
          requestId: 'req_1',
          quoteId: 'qt_1',
          owner: '0x4444444444444444444444444444444444444444',
          to: '0x5555555555555555555555555555555555555555',
          amount: '1000',
          fee: '3',
          deadline: '1800000300',
          signature: { v: 27, r: '0x' + '11'.repeat(32), s: '0x' + '22'.repeat(32) },
        } }],
      } as any,
      env,
    );

    expect(namespace.idFromName).toHaveBeenCalledWith(`${addresses.relayer}:137`);
  });

  test('RelayerWalletDO serializes executor writes', async () => {
    const state = {} as DurableObjectState;
    const walletClient = { writeContract: vi.fn(async () => '0xabc123' as const) };
    const env = { ...makeEnv().env, walletClient } as Env & { walletClient: typeof walletClient };
    const durableObject = new RelayerWalletDO(state, env);
    const response = await durableObject.fetch(new Request('https://do.example/send', {
      method: 'POST',
      body: JSON.stringify({
        owner: '0x4444444444444444444444444444444444444444',
        to: '0x5555555555555555555555555555555555555555',
        amount: '1000',
        fee: '3',
        deadline: '1800000300',
        signature: { v: 27, r: '0x' + '11'.repeat(32), s: '0x' + '22'.repeat(32) },
      }),
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ transactionHash: '0xabc123' });
    expect(walletClient.writeContract).toHaveBeenCalledWith(expect.objectContaining({
      address: addresses.executor,
      functionName: 'executeTransferWithPermit',
      args: [
        '0x4444444444444444444444444444444444444444',
        '0x5555555555555555555555555555555555555555',
        1000n,
        3n,
        1800000300n,
        27,
        '0x' + '11'.repeat(32),
        '0x' + '22'.repeat(32),
      ],
    }));
  });
});
