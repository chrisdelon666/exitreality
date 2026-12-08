import { NextResponse } from "next/server";
import { getConcentration } from "@/lib/concentration";
import { cacheGet, cacheSet } from "@/lib/cache";
import { isValidMint, DEFAULT_MINT } from "@/lib/tokens";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const fetchedAt = new Date().toISOString();
  const url = new URL(req.url);
  const mint = url.searchParams.get("mint") || DEFAULT_MINT;
  const lite = url.searchParams.get("lite") === "1";
  if (!isValidMint(mint)) {
    return NextResponse.json(
      { error: "Invalid Solana mint address", source: "exitreality", fetchedAt },
      { status: 400 }
    );
  }
  const key = `concentration:${mint}:${lite ? "lite" : "full"}`;
  const cached = cacheGet<any>(key);
  if (cached.hit) {
    return NextResponse.json({ data: cached.data, source: cached.data.source, fetchedAt, cacheHit: true });
  }
  try {
    const data = await getConcentration(mint, {}, { lite });
    cacheSet(key, data, { complete: data.complete });
    return NextResponse.json({ data, source: data.source, fetchedAt: data.fetchedAt, cacheHit: false });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Concentration lookup failed", source: "solana-rpc", fetchedAt },
      { status: 502 }
    );
  }
}
