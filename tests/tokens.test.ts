// Validation tests for Solana mint/address handling. A 32–44 character
// base58 string is not automatically a 32-byte address: 44 z's decode to
// 33 bytes and must be rejected before any upstream call.
import test from "node:test";
import assert from "node:assert/strict";
import { base58Decode, isValidMint, isValidSolanaAddress, KNOWN_TOKENS } from "../lib/tokens.ts";

test("isValidMint accepts the known 32-byte token mints", () => {
  for (const t of KNOWN_TOKENS) assert.equal(isValidMint(t.mint), true, t.symbol);
});

test("isValidMint rejects a 44-character base58 string that decodes to 33 bytes", () => {
  const bad = "z".repeat(44);
  assert.equal(base58Decode(bad)?.length, 33);
  assert.equal(isValidMint(bad), false);
});

test("isValidMint rejects wrong lengths and invalid base58 characters", () => {
  assert.equal(isValidMint("1".repeat(44)), false); // 44 zero bytes
  assert.equal(isValidMint("So1111111111111111111111111111111111111111"), false); // 31 chars
  assert.equal(isValidMint("0".repeat(32)), false); // 0 is not base58
  assert.equal(isValidMint(""), false);
});

test("isValidSolanaAddress is the same 32-byte rule used by wallet routes", () => {
  assert.equal(isValidSolanaAddress(KNOWN_TOKENS[0].mint), true);
  assert.equal(isValidSolanaAddress("z".repeat(44)), false);
});
