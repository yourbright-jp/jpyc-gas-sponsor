import Fastify from 'fastify';
import cors from '@fastify/cors';
import { isAddress, type Address, type Hex } from 'viem';

const PERMIT_TYPES = {
  Permit: [
    { name: 'owner', type: 'address' },
    { name: 'spender', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export const EXECUTOR_ABI = [
  {
    type: 'function',
    name: 'executeTransferWithPermit',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'from', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
      { name: 'fee', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
      { name: 'v', type: 'uint8' },
      { name: 'r', type: 'bytes32' },
      { name: 's', type: 'bytes32' },
    ],
    outputs: [],
  },
] as const;

export type PublicClientLike = {
  readContract(args: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
  getTransactionReceipt?(args: { hash: Hex }): Promise<unknown>;
};

export type WalletClientLike = {
  writeContract(args: {
    address: Address;
    abi: typeof EXECUTOR_ABI;
    functionName: 'executeTransferWithPermit';
    args: readonly [Address, Address, bigint, bigint, bigint, number, Hex, Hex];
  }): Promise<Hex>;
};

type QuoteRecord = {
  quoteId: string;
  owner: Address;
  to: Address;
  amount: bigint;
  fee: bigint;
  nonce: bigint;
  deadline: bigint;
  expiresAt: number;
};

type ServerConfig = {
  jpyc: Address;
  executor: Address;
  relayer: Address;
  treasury: Address;
  publicClient: PublicClientLike;
  walletClient: WalletClientLike;
  now?: () => number;
  quoteTtlSeconds?: number;
};

const ERC20_PERMIT_METADATA_ABI = [
  { type: 'function', name: 'name', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  {
    type: 'function',
    name: 'nonces',
    stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
] as const;

function parseAddress(value: unknown, field: string): Address {
  if (typeof value !== 'string' || !isAddress(value)) {
    throw Object.assign(new Error(`${field} must be an EVM address`), { statusCode: 400, code: 'invalid_address' });
  }
  return value as Address;
}

function parseBigIntString(value: unknown, field: string): bigint {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw Object.assign(new Error(`${field} must be a base-10 integer string`), { statusCode: 400, code: 'invalid_amount' });
  }
  return BigInt(value);
}

function parseHex32(value: unknown, field: string): Hex {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw Object.assign(new Error(`${field} must be bytes32 hex`), { statusCode: 400, code: 'invalid_signature' });
  }
  return value as Hex;
}

export function createGasSponsorServer(config: ServerConfig) {
  const app = Fastify({ logger: false });
  const quotes = new Map<string, QuoteRecord>();
  const now = config.now ?? (() => Date.now());
  const quoteTtlSeconds = config.quoteTtlSeconds ?? 300;

  void app.register(cors, { origin: true });

  app.get('/health', async () => ({ ok: true }));

  app.post('/v1/polygon/jpyc/gasless-transfer/quote', async (request, reply) => {
    try {
      const payload = request.body as Record<string, unknown>;
      const owner = parseAddress(payload.owner, 'owner');
      const to = parseAddress(payload.to, 'to');
      const amount = parseBigIntString(payload.amount, 'amount');
      const fee = payload.fee === undefined ? 0n : parseBigIntString(payload.fee, 'fee');
      const tokenName = (await config.publicClient.readContract({
        address: config.jpyc,
        abi: ERC20_PERMIT_METADATA_ABI,
        functionName: 'name',
      })) as string;
      const nonce = (await config.publicClient.readContract({
        address: config.jpyc,
        abi: ERC20_PERMIT_METADATA_ABI,
        functionName: 'nonces',
        args: [owner],
      })) as bigint;
      const createdAt = now();
      const deadline = BigInt(Math.floor(createdAt / 1000) + quoteTtlSeconds);
      const totalDeducted = amount + fee;
      const quoteId = `qt_${createdAt.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      quotes.set(quoteId, { quoteId, owner, to, amount, fee, nonce, deadline, expiresAt: createdAt + quoteTtlSeconds * 1000 });

      return {
        quoteId,
        chainId: 137,
        jpyc: config.jpyc,
        executor: config.executor,
        relayer: config.relayer,
        treasury: config.treasury,
        owner,
        to,
        amount: amount.toString(),
        fee: fee.toString(),
        totalDeducted: totalDeducted.toString(),
        nativeGasRequired: '0',
        deadline: deadline.toString(),
        expiresAt: new Date(createdAt + quoteTtlSeconds * 1000).toISOString(),
        feePolicy: fee === 0n ? { type: 'sponsored_campaign', label: 'Launch campaign' } : { type: 'jpyc_network_fee', label: 'JPYC network fee' },
        permitTypedData: {
          domain: { name: tokenName, version: '1', chainId: 137, verifyingContract: config.jpyc },
          types: PERMIT_TYPES,
          primaryType: 'Permit',
          message: {
            owner,
            spender: config.executor,
            value: totalDeducted.toString(),
            nonce: nonce.toString(),
            deadline: deadline.toString(),
          },
        },
      };
    } catch (error) {
      const err = error as Error & { statusCode?: number; code?: string };
      return reply.status(err.statusCode ?? 500).send({ error: err.code ?? 'quote_failed', message: err.message });
    }
  });

  app.post('/v1/polygon/jpyc/gasless-transfer/submit', async (request, reply) => {
    try {
      const payload = request.body as Record<string, unknown>;
      const quoteId = typeof payload.quoteId === 'string' ? payload.quoteId : '';
      const quote = quotes.get(quoteId);
      if (!quote) return reply.status(404).send({ error: 'quote_not_found' });
      if (now() > quote.expiresAt) return reply.status(410).send({ error: 'quote_expired' });

      const signature = payload.signature as Record<string, unknown> | undefined;
      const v = Number(signature?.v);
      if (!Number.isInteger(v) || (v !== 27 && v !== 28)) {
        return reply.status(400).send({ error: 'invalid_signature' });
      }
      const r = parseHex32(signature?.r, 'r');
      const s = parseHex32(signature?.s, 's');

      const transactionHash = await config.walletClient.writeContract({
        address: config.executor,
        abi: EXECUTOR_ABI,
        functionName: 'executeTransferWithPermit',
        args: [quote.owner, quote.to, quote.amount, quote.fee, quote.deadline, v, r, s],
      });
      quotes.delete(quoteId);
      return { status: 'submitted', transactionHash, quoteId };
    } catch (error) {
      const err = error as Error & { statusCode?: number; code?: string };
      return reply.status(err.statusCode ?? 500).send({ error: err.code ?? 'submit_failed', message: err.message });
    }
  });

  return app;
}
