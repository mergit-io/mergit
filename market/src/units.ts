// Money is always bigint base units. USDC and tUSD both use 6 decimals.
const DEC6 = /^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/;

export function parseUnits6(s: string): bigint {
  if (typeof s !== "string" || !DEC6.test(s)) throw new Error(`invalid 6-dp amount: ${JSON.stringify(s)}`);
  const [whole, frac = ""] = s.split(".");
  return BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(6, "0"));
}

export function formatUnits6(x: bigint): string {
  if (x < 0n) throw new Error("negative amount");
  const whole = x / 1_000_000n;
  const frac = (x % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** x * bps / 10000, floored. 10100 bps = +1%. */
export function applyBps(x: bigint, bps: bigint): bigint {
  return (x * bps) / 10_000n;
}
