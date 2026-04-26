import type { Address, Hex } from 'viem';
import { EXECUTOR_ABI } from './contracts.js';

export type D1DatabaseLike = {
  prepare(sql: string): {
    bind(...args: unknown[]): {
      first<T = unknown>(): Promise<T | null>;
      run(): Promise<unknown>;
    };
  };
};

export type QueueLike = {
  send(message: QueueMessageBody): Promise<void>;
};

export type DurableObjectNamespaceLike = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
};

export type PublicClientLike = {
  readContract(args: {
    address: Address;
    abi: readonly unknown[];
    functionName: string;
    args?: readonly unknown[];
  }): Promise<unknown>;
};

export type WalletClientLike = {
  writeContract(args: {
    address: Address;
    abi: typeof EXECUTOR_ABI;
    functionName: 'executeTransferWithPermit';
    args: readonly [Address, Address, bigint, bigint, bigint, number, Hex, Hex];
  }): Promise<Hex>;
};

export type Env = {
  JPYC_ADDRESS: Address;
  EXECUTOR_ADDRESS: Address;
  RELAYER_ADDRESS: Address;
  TREASURY_ADDRESS: Address;
  POLYGON_RPC_URL: string;
  RELAYER_PRIVATE_KEY: Hex;
  GAS_SPONSOR_DB: D1DatabaseLike;
  RELAYER_WALLET: DurableObjectNamespaceLike;
  GAS_SPONSOR_QUEUE: QueueLike;
  publicClient?: PublicClientLike;
  walletClient?: WalletClientLike;
  now?: () => number;
};

export type SignaturePayload = {
  v: number;
  r: Hex;
  s: Hex;
};

export type QueueMessageBody = {
  requestId: string;
  quoteId: string;
  owner: Address;
  to: Address;
  amount: string;
  fee: string;
  deadline: string;
  signature: SignaturePayload;
};
