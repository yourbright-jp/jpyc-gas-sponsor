import type { Env, QueueMessageBody } from './types.js';
import { json, readJson, sendExecutorTx } from './utils.js';

export class RelayerWalletDO implements DurableObject {
  private readonly env: Env;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(_state: DurableObjectState, env: Env) {
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const body = (await readJson(request)) as unknown as QueueMessageBody;
    const send = async () => {
      const transactionHash = await sendExecutorTx(this.env, body);
      return json({ transactionHash });
    };
    const result = this.chain.then(send, send);
    this.chain = result.catch(() => undefined);
    return result;
  }
}
