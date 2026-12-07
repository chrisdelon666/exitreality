import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ExitReality — What can you actually exit for?",
  description:
    "Exit liquidity analysis for Solana tokens. Live CoinGecko data + Jupiter Swap API v2 quote-only simulation: what a $1k / $10k / $50k sell really returns.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
