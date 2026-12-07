// Cache correctness: complete results are cached; partial/transient failures
// are not, and a successful result can be fetched immediately after a failure.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./resolve-ts-hooks.mjs", import.meta.url);
const { cacheSet, cacheGet, cacheClear, CACHE_TTL_MS } = await import("../lib/cache.ts");

test("cache: complete payload round-trips", () => {
  cacheClear();
  assert.equal(cacheSet("ok", { value: 1 }), true);
  const hit = cacheGet("ok");
  assert.equal(hit.hit, true);
  assert.deepEqual(hit.data, { value: 1 });
  assert.ok(CACHE_TTL_MS > 0);
});

test("cache: explicit partial, nullish, error-shaped and incomplete payloads are not cached", () => {
  cacheClear();
  assert.equal(cacheSet("partial", { value: 1 }, { complete: false }), false);
  assert.equal(cacheGet("partial").hit, false);
  assert.equal(cacheSet("flag", { value: 1, complete: false }), false);
  assert.equal(cacheGet("flag").hit, false);
  assert.equal(cacheSet("flag2", { value: 1, partial: true }), false);
  assert.equal(cacheGet("flag2").hit, false);
  assert.equal(cacheSet("err", { error: "429" }), false);
  assert.equal(cacheGet("err").hit, false);
  assert.equal(cacheSet("nil", null), false);
});

test("cache: a failed/partial attempt cannot poison a later successful recovery", () => {
  cacheClear();
  assert.equal(cacheSet("recover", { value: "partial" }, { complete: false }), false);
  assert.equal(cacheGet("recover").hit, false);
  assert.equal(cacheSet("recover", { value: "complete" }), true);
  const hit = cacheGet("recover");
  assert.equal(hit.hit, true);
  assert.deepEqual(hit.data, { value: "complete" });
});
