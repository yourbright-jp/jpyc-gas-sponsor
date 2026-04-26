# JPYC Gas Sponsor

Polygon JPYC をユーザーの POL/MATIC なしで送るための gasless transfer executor です。

## Design

MVP は `permit + relayer + executor contract` 方式です。

```text
User signs EIP-2612 permit
  spender = JPYCTransferExecutor
  value   = amount + fee

Relayer API pays native POL gas
  -> JPYCTransferExecutor.executeTransferWithPermit(...)

Executor atomically calls
  1. JPYC.permit(owner, executor, amount + fee)
  2. JPYC.transferFrom(owner, recipient, amount)
  3. JPYC.transferFrom(owner, treasury, fee) when fee > 0
```

初期の無料キャンペーンでは `fee = 0` を指定します。将来 JPYC 建て手数料を徴収する場合は、同じ関数で `fee > 0` に変更できます。

## Security properties

- `onlyRelayer`: relayer wallet だけが execute できます。
- `whenNotPaused`: owner が緊急停止できます。
- JPYC token address は constructor で固定されます。
- fee recipient は contract の `treasury` に固定され、user/relayer が calldata で任意指定できません。
- permit, transfer, fee collection は 1 transaction 内で atomic に実行されます。

## Commands

```bash
forge test
forge fmt
forge build
```

## Contract

`src/JPYCTransferExecutor.sol`

```solidity
function executeTransferWithPermit(
    address from,
    address to,
    uint256 amount,
    uint256 fee,
    uint256 deadline,
    uint8 v,
    bytes32 r,
    bytes32 s
) external onlyRelayer whenNotPaused;
```

The signed permit must use:

```text
spender = JPYCTransferExecutor address
value   = amount + fee
```

## API

Relayer API is now Cloudflare-native. It uses:

- Cloudflare Workers + Hono for HTTP routes
- D1 for quotes and request state
- Queues for async transaction jobs
- Durable Objects for per-relayer-wallet serialized tx submission / nonce safety
- Workers Secrets for the relayer private key

Endpoints:

```text
POST /v1/polygon/jpyc/gasless-transfer/quote
POST /v1/polygon/jpyc/gasless-transfer/submit
GET  /v1/polygon/jpyc/gasless-transfer/:requestId
GET  /health
```

Run locally:

```bash
npm install
npm run typecheck
npm test
npm run build
npm run test:fork
```

Create Cloudflare resources:

```bash
npx wrangler d1 create jpyc-gas-sponsor
npx wrangler queues create jpyc-gas-sponsor-tx
```

Then put the returned D1 database id into `wrangler.jsonc` and apply migrations:

```bash
npx wrangler d1 migrations apply jpyc-gas-sponsor --remote
```

Set secrets:

```bash
npx wrangler secret put RELAYER_PRIVATE_KEY
```

Runtime vars in `wrangler.jsonc`:

```bash
POLYGON_RPC_URL=https://...
JPYC_ADDRESS=0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29
EXECUTOR_ADDRESS=0x...
RELAYER_ADDRESS=0x...
TREASURY_ADDRESS=0x...
```

Deploy:

```bash
npm run deploy
```

## Deployment

Deploy the executor with Foundry:

```bash
RELAYER_ADDRESS=0x... \
TREASURY_ADDRESS=0x... \
forge script script/DeployJPYCTransferExecutor.s.sol \
  --rpc-url "$POLYGON_RPC_URL" \
  --broadcast \
  --verify
```

## Notes

- Product wording should be “POL不要 / native gas不要 / JPYCだけで送金可能”.
- If `fee > 0`, avoid saying “gas fee free”; it is JPYC-denominated automatic settlement.
- Relayer API should quote `amount`, `fee`, `totalDeducted`, `deadline`, and EIP-712 permit typed data before asking the user to sign.
