import { describe, expect, test, vi } from 'vitest';
import { createGasSponsorServer } from '../api/server.js';

const addresses = {
  jpyc: '0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29' as const,
  executor: '0x1111111111111111111111111111111111111111' as const,
  relayer: '0x2222222222222222222222222222222222222222' as const,
  treasury: '0x3333333333333333333333333333333333333333' as const,
};

function makeServer() {
  const publicClient = {
    getTransactionReceipt: vi.fn(async () => ({ status: 'success' })),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
      if (functionName === 'name') return 'JPY Coin';
      if (functionName === 'nonces') return 7n;
      throw new Error(`unexpected readContract ${functionName}`);
    }),
  };
  const walletClient = {
    writeContract: vi.fn(async () => '0xabc123' as const),
  };
  return { app: createGasSponsorServer({ ...addresses, publicClient, walletClient }), publicClient, walletClient };
}

describe('gas sponsor API', () => {
  test('quotes a launch-sponsored fee=0 permit request', async () => {
    const { app } = makeServer();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/polygon/jpyc/gasless-transfer/quote',
      payload: {
        owner: '0x4444444444444444444444444444444444444444',
        to: '0x5555555555555555555555555555555555555555',
        amount: '1000000000000000000000',
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.fee).toBe('0');
    expect(body.totalDeducted).toBe('1000000000000000000000');
    expect(body.nativeGasRequired).toBe('0');
    expect(body.permitTypedData.domain.chainId).toBe(137);
    expect(body.permitTypedData.domain.verifyingContract).toBe(addresses.jpyc);
    expect(body.permitTypedData.message.spender).toBe(addresses.executor);
    expect(body.permitTypedData.message.value).toBe('1000000000000000000000');
    expect(body.feePolicy.type).toBe('sponsored_campaign');

    await app.close();
  });

  test('quotes a JPYC-denominated fee and submits the matching executor call', async () => {
    const { app, walletClient } = makeServer();

    const quote = await app.inject({
      method: 'POST',
      url: '/v1/polygon/jpyc/gasless-transfer/quote',
      payload: {
        owner: '0x4444444444444444444444444444444444444444',
        to: '0x5555555555555555555555555555555555555555',
        amount: '1000',
        fee: '3',
      },
    });
    const quoteBody = quote.json();

    const submit = await app.inject({
      method: 'POST',
      url: '/v1/polygon/jpyc/gasless-transfer/submit',
      payload: {
        quoteId: quoteBody.quoteId,
        signature: {
          v: 27,
          r: '0x' + '11'.repeat(32),
          s: '0x' + '22'.repeat(32),
        },
      },
    });

    expect(submit.statusCode).toBe(200);
    expect(submit.json()).toMatchObject({ transactionHash: '0xabc123', status: 'submitted' });
    expect(walletClient.writeContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: addresses.executor,
        functionName: 'executeTransferWithPermit',
        args: [
          '0x4444444444444444444444444444444444444444',
          '0x5555555555555555555555555555555555555555',
          1000n,
          3n,
          BigInt(quoteBody.deadline),
          27,
          '0x' + '11'.repeat(32),
          '0x' + '22'.repeat(32),
        ],
      }),
    );

    await app.close();
  });

  test('rejects submit payloads whose quote has expired or is unknown', async () => {
    const { app } = makeServer();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/polygon/jpyc/gasless-transfer/submit',
      payload: {
        quoteId: 'qt_missing',
        signature: { v: 27, r: '0x' + '11'.repeat(32), s: '0x' + '22'.repeat(32) },
      },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe('quote_not_found');
    await app.close();
  });
});
