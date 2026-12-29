import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "Aadi X Host — Your code. Your own cloud.",
  description: "A private hosting control center for Python bots, Node.js services, APIs and websites."
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}