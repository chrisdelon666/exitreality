// Formatting/semantics regression tests for long-tail prices, timestamps and
// shared shortfall colors.
import test from "node:test";
import assert from "node:assert/strict";
import {
  fmtPrice,
  fmtDateTime,
  fmtTime,
  shortfallTone,
  shortfallLabel,
  fmtUsdAdaptive,
} from "../lib/math.ts";

test("fmtPrice preserves significant digits for low-priced tokens", () => {
  assert.equal(fmtPrice(0.000001939382062), "$0.00000193938");
  assert.equal(fmtPrice(0.048914), "$0.048914");
  assert.equal(fmtPrice(1.2345), "$1.23");
  assert.equal(fmtPrice(0), "$0.00");
  assert.equal(fmtPrice(null), "—");
});

test("fmtDateTime and fmtTime include an explicit timezone", () => {
  const iso = "2026-12-07T10:18:28Z";
  const date = fmtDateTime(iso);
  assert.ok(/[A-Za-z]{2,5}$|GMT|UTC/.test(date), `date=${date}`);
  assert.ok(date.includes("2026"), `date=${date}`);
  const time = fmtTime(iso);
  assert.ok(/[A-Za-z]{2,5}$|GMT|UTC/.test(time), `time=${time}`);
  assert.equal(fmtDateTime(null), "—");
  assert.equal(fmtTime("not-a-date"), "—");
});

test("fmtUsdAdaptive keeps a small non-zero stablecoin balance visible", () => {
  assert.equal(fmtUsdAdaptive(0.0001), "$0.0001");
  assert.equal(fmtUsdAdaptive(0), "$0.00");
  assert.equal(fmtUsdAdaptive(22_297.27), "$22,297.27");
  assert.equal(fmtUsdAdaptive(null), "—");
});

test("shortfallTone: zero is neutral, positive is cost, negative is improvement", () => {
  assert.equal(shortfallTone(0), "neutral");
  assert.equal(shortfallTone(null), "neutral");
  assert.equal(shortfallTone(0.1), "cost");
  assert.equal(shortfallTone(2), "severe");
  assert.equal(shortfallTone(-0.4), "improvement");
  assert.equal(shortfallLabel(0), "at reference price");
  assert.equal(shortfallLabel(0.4), "cost");
  assert.equal(shortfallLabel(-0.4), "price improvement");
});
