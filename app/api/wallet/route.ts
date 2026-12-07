import { NextResponse } from "next/server";
import { analyzeWallet } from "@/lib/wallet";
import { isValidSolanaAddress } from "@/lib/solana";
import { cacheGet, cacheSet } from "@/lib/cache";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const fetchedAt = new Date().toISOString();
  const address = new URL(req.url).searchParams.get("address") || "";
  if (!isValidSolanaAddress(address)) {
    return NextResponse.json(
      { error: "Invalid Solana wallet address", source: "exitreality", fetchedAt },
      { status: 400 }
    );
  }
  const key = `wallet:${address}`;
  const cached = cacheGet<any>(key);
  if (cached.hit) {
    return NextResponse.json({ data: cached.data, source: cached.data.source, fetchedAt, cacheHit: true });
  }
  try {
    const data = await analyzeWallet(address);
    cacheSet(key, data, { complete: data.complete });
    return NextResponse.json({ data, source: data.source, fetchedAt: data.fetchedAt, cacheHit: false, partial: !data.complete });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Wallet analysis failed", source: "solana-rpc", fetchedAt },
      { status: 502 }
    );
  }
}
