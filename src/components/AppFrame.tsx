"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  ArrowLeft,
  Bot,
  Boxes,
  Command,
  Gauge,
  LayoutDashboard,
  Rocket,
  Sparkles,
} from "lucide-react";

const links = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/deployments", label: "Deployments", icon: Rocket },
  { href: "/bots", label: "Bot hosting", icon: Bot },
  { href: "/activity", label: "Activity", icon: Activity },
  { href: "/usage", label: "Usage & quotas", icon: Gauge },
];

export default function AppFrame({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const pathname = usePathname();
  return (
    <main className="app-shell min-h-screen">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />
      <div className="flex min-h-screen">
        <aside className="sidebar fixed inset-y-0 left-0 z-40 hidden w-[258px] flex-col px-5 py-6 lg:static lg:flex">
          <Link href="/" className="flex items-center gap-3 px-2">
            <div className="brand-mark">
              <Command size={20} />
            </div>
            <div>
              <div className="text-[15px] font-bold tracking-[.12em]">
                AADI <span className="text-violet-300">X HOST</span>
              </div>
              <div className="mt-1 text-[9px] tracking-[.28em] text-slate-500">YOUR CLOUD WORKSPACE</div>
            </div>
          </Link>
          <div className="mt-11 px-3 text-[9px] font-bold tracking-[.25em] text-slate-600">WORKSPACE</div>
          <nav className="mt-3 space-y-1">
            {links.map(({ href, label, icon: Icon }) => {
              const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
              return (
                <Link key={href} href={href} className={`nav-link ${active ? "nav-link-active" : ""}`}>
                  <Icon size={17} />
                  <span>{label}</span>
                </Link>
              );
            })}
          </nav>
          <Link href="/" className="nav-link mt-6">
            <ArrowLeft size={17} />
            <span>Dashboard</span>
          </Link>
          <div className="mt-auto rounded-2xl border border-violet-400/15 bg-gradient-to-br from-violet-500/[.12] to-cyan-500/[.04] p-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-violet-200">
              <Sparkles size={15} /> Built for your stack
            </div>
            <p className="mt-2 text-[11px] leading-5 text-slate-400">
              One control room for bots, APIs, websites and worker apps.
            </p>
          </div>
        </aside>

        <section className="min-w-0 flex-1">
          <header className="topbar sticky top-0 z-20 flex h-[72px] items-center justify-between gap-3 px-5 md:px-8">
            <div className="flex items-center gap-3">
              <Link href="/" className="icon-btn lg:hidden" aria-label="Back to dashboard">
                <Boxes size={16} />
              </Link>
              <div>
                <div className="text-sm font-semibold">{title}</div>
                <div className="mt-1 text-[10px] text-slate-500">
                  Workspace <span className="px-1.5 text-slate-700">/</span>
                  {subtitle}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">{actions}</div>
          </header>
          <div className="mx-auto max-w-[1450px] px-5 py-7 md:px-8 md:py-9">{children}</div>
          <footer className="mx-auto flex max-w-[1450px] flex-wrap items-center justify-between gap-2 border-t border-white/[.055] px-5 py-5 text-[10px] text-slate-600 md:px-8">
            <span>© 2026 Aadi X Host · Built for your own infrastructure</span>
            <span className="flex items-center gap-2">
              <span className="pulse-dot" /> Dashboard online
            </span>
          </footer>
        </section>
      </div>
    </main>
  );
}
