import { test } from "node:test";
import assert from "node:assert/strict";
import { parseUnits6, formatUnits6, applyBps } from "../src/units.ts";

test("parseUnits6", () => {
  assert.equal(parseUnits6("0.5"), 500000n);
  assert.equal(parseUnits6("1"), 1000000n);
  assert.equal(parseUnits6("10.000001"), 10000001n);
  assert.equal(parseUnits6("0"), 0n);
});
test("parseUnits6 rejects bad input", () => {
  for (const bad of ["1e3", "-1", "-0.5", "", ".", "1.0000001", "abc", " 1", "0x10"]) {
    assert.throws(() => parseUnits6(bad), undefined, bad);
  }
});
test("formatUnits6 round trips", () => {
  assert.equal(formatUnits6(500000n), "0.5");
  assert.equal(formatUnits6(1000000n), "1");
  assert.equal(formatUnits6(10000001n), "10.000001");
  assert.equal(formatUnits6(0n), "0");
});
test("applyBps floors", () => {
  assert.equal(applyBps(10001n, 10100n), 10101n);
  assert.equal(applyBps(999n, 10100n), 1008n); // 1008.99 floors
  assert.equal(applyBps(100n, 10000n), 100n);
});
