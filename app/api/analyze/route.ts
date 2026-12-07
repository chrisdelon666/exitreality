import { NextResponse } from "next/server";
import { getAnalyze } from "@/lib/analyze";
import { cacheGet, cacheSet } from "@/lib/cache";
import { isValidMint, DEFAULT_MINT } from "@/lib/tokens";
import { UpstreamError } from "@/lib/coingecko";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const fetchedAt = new Date().toISOString();
  const mint = new URL(req.url).searchParams.get("mint") || DEFAULT_MINT;
  if (!isValidMint(mint)) {
    return NextResponse.json(
      { error: "Invalid Solana mint address", source: "exitreality", fetchedAt },
      { status: 400 }
    );
  }
  const key = `analyze:${mint}`;
  const cached = cacheGet<any>(key);
  if (cached.hit) {
    return NextResponse.json({ data: cached.data, source: cached.data.source, fetchedAt, cacheHit: true });
  }
  try {
    const data = await getAnalyze(mint);
    cacheSet(key, data);
    return NextResponse.json({ data, source: data.source, fetchedAt: data.fetchedAt, cacheHit: false });
  } catch (e) {
    const status = e instanceof UpstreamError ? e.status : 502;
    const message = e instanceof Error ? e.message : "Upstream failure";
    const errorType =
      status === 429 ? "rate-limit"
        : status === 401 || status === 403 ? "auth"
        : /no usable price|invalid|not found/i.test(message) ? "invalid-token"
        : status >= 500 ? "transient"
        : "permanent";
    return NextResponse.json(
      { error: message, errorType, retryable: errorType === "rate-limit" || errorType === "transient", source: "coingecko", fetchedAt },
      { status }
    );
  }
}
