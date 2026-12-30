import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

import {
  computeOracleFairAndMinOut,
  computeSoroswapV1AmountOut,
} from "../server/indexer.mjs";

// USDC -> EURC parity pool. Soroswap and OracleGuard replay at Testnet ledger 6521286.
const pool = JSON.parse(
  readFileSync(new URL("./fixtures/parity-quotes.json", import.meta.url), "utf8")
);

for (const { amountIn, amountOut, minOut } of pool.quotes) {
  it(`matches the parity quote for ${amountIn} at ledger ${pool.ledger}`, () => {
    const quoted = computeSoroswapV1AmountOut(
      BigInt(amountIn),
      BigInt(pool.reserveUsdc),
      BigInt(pool.reserveEurc)
    );
    const floor = computeOracleFairAndMinOut(
      BigInt(amountIn),
      BigInt(pool.priceIn),
      BigInt(pool.priceOut),
      pool.slippageBps
    ).minOut;
    assert.equal(floor, BigInt(minOut));
    assert.equal(quoted, BigInt(amountOut));
  });
}
