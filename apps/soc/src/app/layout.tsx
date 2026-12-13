import type { Metadata } from "next";
import { Barlow, Geist_Mono } from "next/font/google";

import "../index.css";
import Providers from "@/components/providers";

const barlow = Barlow({
  variable: "--font-barlow",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "Vehicle SOC", template: "%s | Vehicle SOC" },
  description: "Security operations for the connected fleet: detect, investigate and respond.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${barlow.variable} ${geistMono.variable} antialiased`}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
