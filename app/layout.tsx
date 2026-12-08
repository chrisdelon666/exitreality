import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://exitreality.vercel.app"),
  title: "ExitReality — What can you actually exit for?",
  description:
    "Real-time Solana exit-liquidity intelligence. Live CoinGecko Onchain API + Jupiter Swap API v2 quote-only orders: Paper FDV vs. realizable USDC exit depth, multi-pool HHI fragility, and read-only wallet forensics.",
  openGraph: {
    title: "ExitReality — Solana Exit-Liquidity Forensics",
    description:
      "Paper FDV vs. realizable USDC exit depth across Solana long-tail tokens and xStocks RWAs. Live CoinGecko Onchain API + Jupiter Swap API v2 (quote-only, zero custody).",
    url: "https://exitreality.vercel.app",
    siteName: "ExitReality",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "ExitReality — What can you actually exit for?",
    description:
      "Live Solana exit-liquidity forensics powered by CoinGecko Onchain API, Jupiter Swap API v2 (quote-only), and Solana RPC.",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
