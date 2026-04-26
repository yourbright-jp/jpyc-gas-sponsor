import { createPublicClient, createWalletClient, http, isAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { polygon } from 'viem/chains';
import { EXECUTOR_ABI } from './contracts.js';
import type { Env, PublicClientLike, SignaturePayload, WalletClientLike } from './types.js';

export function now(env: Env): number {
  return env.now?.() ?? Date.now();
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
    return body as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function parseAddress(value: unknown, field: string): Address {
  if (typeof value !== 'string' || !isAddress(value)) throw httpError(400, 'invalid_address', `${field} must be an EVM address`);
  return value as Address;
}

export function parseBigIntString(value: unknown, field: string): bigint {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw httpError(400, 'invalid_amount', `${field} must be a base-10 integer string`);
  return BigInt(value);
}

export function parseHex32(value: unknown, field: string): Hex {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) throw httpError(400, 'invalid_signature', `${field} must be bytes32 hex`);
  return value as Hex;
}

export function parseSignature(value: unknown): SignaturePayload {
  const signature = value as Record<string, unknown> | undefined;
  const v = Number(signature?.v);
  if (!Number.isInteger(v) || (v !== 27 && v !== 28)) throw httpError(400, 'invalid_signature', 'v must be 27 or 28');
  return { v, r: parseHex32(signature?.r, 'r'), s: parseHex32(signature?.s, 's') };
}

export function httpError(statusCode: number, code: string, message: string): Error & { statusCode: number; code: string } {
  return Object.assign(new Error(message), { statusCode, code });
}

export function errorResponse(error: unknown): Response {
  const err = error as Error & { statusCode?: number; code?: string };
  return json({ error: err.code ?? 'internal_error', message: err.message }, err.statusCode ?? 500);
}

export function newId(prefix: string, timestamp = Date.now()): string {
  return `${prefix}_${timestamp.toString(36)}_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
}

export function publicClient(env: Env): PublicClientLike {
  if (env.publicClient) return env.publicClient;
  return createPublicClient({ chain: polygon, transport: http(env.POLYGON_RPC_URL) }) as PublicClientLike;
}

export function walletClient(env: Env): WalletClientLike {
  if (env.walletClient) return env.walletClient;
  const account = privateKeyToAccount(env.RELAYER_PRIVATE_KEY);
  return createWalletClient({ account, chain: polygon, transport: http(env.POLYGON_RPC_URL) }) as WalletClientLike;
}

export async function sendExecutorTx(env: Env, body: {
  owner: Address;
  to: Address;
  amount: string;
  fee: string;
  deadline: string;
  signature: SignaturePayload;
}): Promise<Hex> {
  return walletClient(env).writeContract({
    address: env.EXECUTOR_ADDRESS,
    abi: EXECUTOR_ABI,
    functionName: 'executeTransferWithPermit',
    args: [
      body.owner,
      body.to,
      BigInt(body.amount),
      BigInt(body.fee),
      BigInt(body.deadline),
      body.signature.v,
      body.signature.r,
      body.signature.s,
    ],
  });
}
