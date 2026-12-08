import type { Metadata } from "next";
import Link from "next/link";
import { Inter } from "next/font/google";
import { Plus, Telescope } from "lucide-react";
import { AppGate } from "@/components/app-gate";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: "Catalejo Deal Desk",
  description: "Screening financiero y due diligence preliminar para Private Equity en Colombia y Latinoamérica.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" className={inter.variable}>
      <body className="min-h-screen font-sans">
        <header className="sticky top-0 z-40 h-14 border-b bg-card/95 backdrop-blur print:hidden">
          <div className="flex h-full items-center justify-between px-4 sm:px-6">
            <Link href="/" className="flex min-w-0 items-center gap-2.5 whitespace-nowrap font-semibold tracking-tight">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <Telescope className="h-[18px] w-[18px]" aria-hidden />
              </span>
              <span>
                Catalejo <span className="hidden font-normal text-muted-foreground sm:inline">Deal Desk</span>
              </span>
            </Link>
            <nav className="flex shrink-0 items-center gap-2 whitespace-nowrap text-sm">
              <Link href="/" className="hidden rounded-md px-3 py-2 font-medium text-muted-foreground hover:bg-muted hover:text-foreground sm:inline">
                Operaciones
              </Link>
              <Link
                href="/deals/new"
                className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-2 font-medium text-primary-foreground hover:bg-primary/90"
              >
                <Plus className="h-4 w-4" aria-hidden /> Nueva operación
              </Link>
            </nav>
          </div>
        </header>
        <AppGate>{children}</AppGate>
      </body>
    </html>
  );
}
