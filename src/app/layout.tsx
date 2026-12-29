import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "Aadi X Host — Deploy without the chaos",
  description: "A personal project deployment dashboard for GitHub and ZIP-based apps."
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}