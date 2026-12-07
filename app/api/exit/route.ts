import { NextResponse } from "next/server";
import { getExit } from "@/lib/exit";
import { cacheGet, cacheSet } from "@/lib/cache";
import { isValidMint, DEFAULT_MINT } from "@/lib/tokens";
import { JupiterError } from "@/lib/jupiter";

export const dynamic = "force-dynamic";

const DEFAULT_SIZES = [1000, 10000, 50000];

function parseSizes(raw: string | null): number[] | null {
  if (!raw) return DEFAULT_SIZES;
  const sizes = raw
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n >= 10 && n <= 1_000_000);
  if (sizes.length === 0 || sizes.length > 6) return null;
  return [...new Set(sizes)].sort((a, b) => a - b);
}

export async function GET(req: Request) {
  const fetchedAt = new Date().toISOString();
  const params = new URL(req.url).searchParams;
  const mint = params.get("mint") || DEFAULT_MINT;
  if (!isValidMint(mint)) {
    return NextResponse.json(
      { error: "Invalid Solana mint address", source: "exitreality", fetchedAt },
      { status: 400 }
    );
  }
  const sizes = parseSizes(params.get("sizes"));
  if (!sizes) {
    return NextResponse.json(
      { error: "sizes must be 1-6 comma-separated USD amounts between 10 and 1000000", source: "exitreality", fetchedAt },
      { status: 400 }
    );
  }
  const ladder = params.get("ladder") !== "0";
  const key = `exit:${mint}:${sizes.join(",")}:${ladder ? "ladder" : "rows"}`;
  const cached = cacheGet<any>(key);
  if (cached.hit) {
    return NextResponse.json({ data: cached.data, source: cached.data.source, fetchedAt, cacheHit: true });
  }
  try {
    const data = await getExit(mint, sizes, { ladder });
    cacheSet(key, data);
    return NextResponse.json({ data, source: data.source, fetchedAt: data.fetchedAt, cacheHit: false });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Exit simulation failed";
    const status = e instanceof JupiterError ? e.status : 502;
    const errorType =
      /no route/i.test(message) ? "no-route"
        : status === 429 ? "rate-limit"
        : status === 408 || status === 504 || /timed out/i.test(message) ? "timeout"
        : status >= 500 ? "transient"
        : "permanent";
    const httpStatus = errorType === "rate-limit" ? 429 : errorType === "no-route" ? 404 : status;
    return NextResponse.json(
      { error: message, errorType, retryable: errorType === "rate-limit" || errorType === "timeout" || errorType === "transient", source: "jupiter-v2", fetchedAt },
      { status: httpStatus }
    );
  }
}
