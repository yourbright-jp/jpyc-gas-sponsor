import { Hono } from 'hono';
import type { Address } from 'viem';
import { ERC20_PERMIT_METADATA_ABI, PERMIT_TYPES } from './contracts.js';
import type { Env, QueueMessageBody } from './types.js';
import { errorResponse, json, newId, now, parseAddress, parseBigIntString, parseSignature, publicClient, readJson } from './utils.js';

const QUOTE_TTL_SECONDS = 300;

type Variables = { env: Env };
const app = new Hono<{ Bindings: Env; Variables: Variables }>();

app.use('*', async (c, next) => {
  c.set('env', c.env);
  await next();
});

app.get('/health', (c) => c.json({ ok: true }));

app.post('/v1/polygon/jpyc/gasless-transfer/quote', async (c) => {
  try {
    const env = c.get('env');
    const payload = await readJson(c.req.raw);
    const owner = parseAddress(payload.owner, 'owner');
    const to = parseAddress(payload.to, 'to');
    const amount = parseBigIntString(payload.amount, 'amount');
    const fee = payload.fee === undefined ? 0n : parseBigIntString(payload.fee, 'fee');
    const client = publicClient(env);
    const tokenName = (await client.readContract({ address: env.JPYC_ADDRESS, abi: ERC20_PERMIT_METADATA_ABI, functionName: 'name' })) as string;
    const nonce = (await client.readContract({ address: env.JPYC_ADDRESS, abi: ERC20_PERMIT_METADATA_ABI, functionName: 'nonces', args: [owner] })) as bigint;
    const createdAt = now(env);
    const deadline = BigInt(Math.floor(createdAt / 1000) + QUOTE_TTL_SECONDS);
    const expiresAt = createdAt + QUOTE_TTL_SECONDS * 1000;
    const quoteId = newId('qt', createdAt);
    const totalDeducted = amount + fee;

    await env.GAS_SPONSOR_DB.prepare(
      'INSERT INTO quotes (quote_id, owner, recipient, amount, fee, nonce, deadline, expires_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(quoteId, owner, to, amount.toString(), fee.toString(), nonce.toString(), deadline.toString(), expiresAt, 'quoted', createdAt).run();

    return c.json({
      quoteId,
      chainId: 137,
      jpyc: env.JPYC_ADDRESS,
      executor: env.EXECUTOR_ADDRESS,
      relayer: env.RELAYER_ADDRESS,
      treasury: env.TREASURY_ADDRESS,
      owner,
      to,
      amount: amount.toString(),
      fee: fee.toString(),
      totalDeducted: totalDeducted.toString(),
      nativeGasRequired: '0',
      deadline: deadline.toString(),
      expiresAt: new Date(expiresAt).toISOString(),
      feePolicy: fee === 0n ? { type: 'sponsored_campaign', label: 'Launch campaign' } : { type: 'jpyc_network_fee', label: 'JPYC network fee' },
      permitTypedData: {
        domain: { name: tokenName, version: '1', chainId: 137, verifyingContract: env.JPYC_ADDRESS },
        types: PERMIT_TYPES,
        primaryType: 'Permit',
        message: { owner, spender: env.EXECUTOR_ADDRESS, value: totalDeducted.toString(), nonce: nonce.toString(), deadline: deadline.toString() },
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
});

app.post('/v1/polygon/jpyc/gasless-transfer/submit', async (c) => {
  try {
    const env = c.get('env');
    const payload = await readJson(c.req.raw);
    const quoteId = typeof payload.quoteId === 'string' ? payload.quoteId : '';
    const quote = await env.GAS_SPONSOR_DB.prepare('SELECT * FROM quotes WHERE quote_id = ?').bind(quoteId).first<Record<string, unknown>>();
    if (!quote) return c.json({ error: 'quote_not_found' }, 404);
    if (now(env) > Number(quote.expires_at)) return c.json({ error: 'quote_expired' }, 410);
    const signature = parseSignature(payload.signature);
    const requestId = newId('req', now(env));
    const body: QueueMessageBody = {
      requestId,
      quoteId,
      owner: quote.owner as Address,
      to: quote.recipient as Address,
      amount: String(quote.amount),
      fee: String(quote.fee),
      deadline: String(quote.deadline),
      signature,
    };
    await env.GAS_SPONSOR_DB.prepare(
      'INSERT INTO requests (request_id, quote_id, status, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(requestId, quoteId, 'queued', JSON.stringify(body), now(env), now(env)).run();
    await env.GAS_SPONSOR_QUEUE.send(body);
    return c.json({ requestId, quoteId, status: 'queued' }, 202);
  } catch (error) {
    return errorResponse(error);
  }
});

app.get('/v1/polygon/jpyc/gasless-transfer/:requestId', async (c) => {
  const row = await c.env.GAS_SPONSOR_DB.prepare('SELECT * FROM requests WHERE request_id = ?').bind(c.req.param('requestId')).first<Record<string, unknown>>();
  if (!row) return c.json({ error: 'request_not_found' }, 404);
  return c.json(row);
});

async function processQueueMessage(env: Env, body: QueueMessageBody): Promise<void> {
  const id = env.RELAYER_WALLET.idFromName(`${env.RELAYER_ADDRESS}:137`);
  const object = env.RELAYER_WALLET.get(id);
  await env.GAS_SPONSOR_DB.prepare('UPDATE requests SET status = ?, updated_at = ? WHERE request_id = ?').bind('broadcasting', now(env), body.requestId).run();
  const response = await object.fetch(new Request('https://relayer-wallet.local/send', { method: 'POST', body: JSON.stringify(body) }));
  if (!response.ok) throw new Error(`relayer DO failed: ${response.status}`);
  const result = await response.json() as { transactionHash?: string };
  await env.GAS_SPONSOR_DB.prepare('UPDATE requests SET status = ?, tx_hash = ?, updated_at = ? WHERE request_id = ?').bind('submitted', result.transactionHash ?? null, now(env), body.requestId).run();
}

export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<QueueMessageBody>, env: Env): Promise<void> {
    for (const message of batch.messages) await processQueueMessage(env, message.body);
  },
};

export { processQueueMessage };
