import { NextResponse } from "next/server";
import { buildBriefMarkdown } from "@/lib/brief";
import { getCompare } from "@/lib/compare";
import { analyzeWallet } from "@/lib/wallet";
import { getConcentration } from "@/lib/concentration";
import { getExit } from "@/lib/exit";
import { getAnalyze } from "@/lib/analyze";
import { cacheGet, cacheSet } from "@/lib/cache";
import { isValidMint, KNOWN_TOKENS, DEFAULT_MINT } from "@/lib/tokens";
import { isValidSolanaAddress } from "@/lib/solana";

export const dynamic = "force-dynamic";

const DEFAULT_MINTS = KNOWN_TOKENS.map((t) => t.mint);
const DEFAULT_SIZES = [1000, 10000, 50000];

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
  const mintsRaw = params.get("mints");
  const mints = mintsRaw ? mintsRaw.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_MINTS;
  if (mints.length < 2 || mints.length > 5 || !mints.every(isValidMint)) {
    return NextResponse.json(
      { error: "mints must be 2-5 valid Solana mint addresses", source: "exitreality", fetchedAt },
      { status: 400 }
    );
  }
  const walletAddr = params.get("wallet") || "";
  if (walletAddr && !isValidSolanaAddress(walletAddr)) {
    return NextResponse.json(
      { error: "Invalid Solana wallet address", source: "exitreality", fetchedAt },
      { status: 400 }
    );
  }
  const format = params.get("format") || "json";

  const key = `brief:${mint}:${[...new Set(mints)].join(",")}:${walletAddr || "-"}`;
  const cached = cacheGet<any>(key);
  if (cached.hit) {
    const data = cached.data;
    if (format === "md") {
      return new Response(data.markdown, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
    }
    return NextResponse.json({ data, source: data.source, fetchedAt, cacheHit: true });
  }

  try {
    // Bounded upstream calls: compare (<=5 tokens x <=3 sizes) + concentration
    // (RPC only) + one getExit for the primary mint + optional wallet.
    const [compare, concentration, exit, analyze, wallet] = await Promise.all([
      getCompare(mints, DEFAULT_SIZES).catch(() => null),
      getConcentration(mint).catch(() => null),
      getExit(mint, DEFAULT_SIZES).catch(() => null),
      getAnalyze(mint).catch(() => null),
      walletAddr ? analyzeWallet(walletAddr).catch(() => null) : Promise.resolve(null),
    ]);
    // A brief with no live section at all is not a research brief. Fail
    // explicitly instead of returning a 200 document full of "not available".
    if (!analyze && !exit && !compare?.tokens.length && !wallet && !concentration) {
      return NextResponse.json(
        { error: "No live data available for this brief", source: "exitreality", fetchedAt },
        { status: 502 }
      );
    }
    const primarySymbol =
      analyze?.symbol ?? compare?.tokens.find((t) => t.mint === mint)?.symbol ?? exit?.symbol ?? "???";
    const markdown = buildBriefMarkdown({
      title: `ExitReality research brief — ${primarySymbol}`,
      generatedAt: fetchedAt,
      primaryMint: mint,
      primarySymbol,
      compare,
      wallet,
      concentration,
      exit,
      analyze,
    });
    const data = {
      markdown,
      generatedAt: fetchedAt,
      mint,
      mints,
      walletAddress: walletAddr || null,
      source: "CoinGecko Onchain API + Jupiter Swap API v2 (quote-only) + Solana RPC",
      complete: Boolean(
        analyze &&
        exit &&
        compare?.complete &&
        concentration?.complete &&
        (!walletAddr || wallet?.complete)
      ),
    };
    cacheSet(key, data, { complete: data.complete });
    if (format === "md") {
      return new Response(markdown, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
    }
    return NextResponse.json({ data, source: data.source, fetchedAt, cacheHit: false });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Brief generation failed", source: "exitreality", fetchedAt },
      { status: 502 }
    );
  }
}
