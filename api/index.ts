import { createPublicClient, createWalletClient, http, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { polygon } from 'viem/chains';
import { createGasSponsorServer } from './server.js';

function envAddress(name: string): Address {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value as Address;
}

const rpcUrl = process.env.POLYGON_RPC_URL;
const privateKey = process.env.RELAYER_PRIVATE_KEY;
if (!rpcUrl) throw new Error('Missing POLYGON_RPC_URL');
if (!privateKey) throw new Error('Missing RELAYER_PRIVATE_KEY');

const account = privateKeyToAccount(privateKey as `0x${string}`);
const publicClient = createPublicClient({ chain: polygon, transport: http(rpcUrl) });
const walletClient = createWalletClient({ account, chain: polygon, transport: http(rpcUrl) });

const app = createGasSponsorServer({
  jpyc: envAddress('JPYC_ADDRESS'),
  executor: envAddress('EXECUTOR_ADDRESS'),
  relayer: account.address,
  treasury: envAddress('TREASURY_ADDRESS'),
  publicClient,
  walletClient,
});

const port = Number(process.env.PORT ?? 8080);
await app.listen({ host: '0.0.0.0', port });
