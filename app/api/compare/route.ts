import { NextResponse } from "next/server";
import { getCompare } from "@/lib/compare";
import { cacheGet, cacheSet } from "@/lib/cache";
import { isValidMint, KNOWN_TOKENS } from "@/lib/tokens";

export const dynamic = "force-dynamic";

const DEFAULT_MINTS = KNOWN_TOKENS.map((t) => t.mint);
const DEFAULT_SIZES = [1000, 10000, 50000];

function parseSizes(raw: string | null): number[] | null {
  if (!raw) return DEFAULT_SIZES;
  const sizes = raw
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n >= 10 && n <= 1_000_000);
  if (sizes.length === 0 || sizes.length > 4) return null;
  return [...new Set(sizes)].sort((a, b) => a - b);
}

export async function GET(req: Request) {
  const fetchedAt = new Date().toISOString();
  const params = new URL(req.url).searchParams;
  const mintsRaw = params.get("mints");
  const mints = mintsRaw ? mintsRaw.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_MINTS;
  if (mints.length < 2 || mints.length > 5 || !mints.every(isValidMint)) {
    return NextResponse.json(
      { error: "mints must be 2-5 valid Solana mint addresses", source: "exitreality", fetchedAt },
      { status: 400 }
    );
  }
  const sizes = parseSizes(params.get("sizes"));
  if (!sizes) {
    return NextResponse.json(
      { error: "sizes must be 1-4 comma-separated USD amounts between 10 and 1000000", source: "exitreality", fetchedAt },
      { status: 400 }
    );
  }
  const key = `compare:${[...new Set(mints)].join(",")}:${sizes.join(",")}`;
  const cached = cacheGet<any>(key);
  if (cached.hit) {
    return NextResponse.json({ data: cached.data, source: cached.data.source, fetchedAt, cacheHit: true });
  }
  try {
    const data = await getCompare(mints, sizes);
    cacheSet(key, data, { complete: data.complete });
    return NextResponse.json({ data, source: data.source, fetchedAt: data.fetchedAt, cacheHit: false });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Comparison failed", source: "coingecko+jupiter-v2", fetchedAt },
      { status: 502 }
    );
  }
}
