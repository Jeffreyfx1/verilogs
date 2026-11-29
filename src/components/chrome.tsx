import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Glyph, glyph } from "@/components/icons";
import { NoticeBell } from "@/components/bell";
import { AnnounceBar } from "@/components/announce-bar";
import { CmsHtml } from "@/components/rich-text";
import { Logo } from "@/components/ui";
import { publicPage } from "@/lib/cms-fns";
import { supportChatUrl } from "@/lib/support-link";
import { useStore, useUser } from "@/lib/store";

const LINKS = [
  { href: "/#offer", label: "Services" },
  { href: "/#why", label: "Features" },
  { href: "/#how", label: "How it works" },
];

export function PublicHeader() {
  const user = useUser();
  const brand = useStore((s) => s.settings.brand);
  const [open, setOpen] = useState(false);
  const home = user ? (user.role === "admin" ? "/admin" : "/dashboard") : "/login";
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-card/95 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-2 px-3 sm:gap-4 sm:px-4">
        <Link to="/" className="mr-1" onClick={() => setOpen(false)} aria-label={brand}>
          <Logo />
        </Link>
        <nav className="nav-desk items-center gap-6 text-sm font-medium text-muted">
          {LINKS.map((l) => (
            <a key={l.href} href={l.href} className="hover:text-ink">
              {l.label}
            </a>
          ))}
        </nav>
        <span className="flex-1" />
        <NoticeBell />
        <div className="nav-desk items-center gap-2">
          {user ? (
            <Link to={home} className="btn-gradient rounded-xl px-4 py-2 text-sm font-semibold">
              {user.role === "admin" ? "Admin" : "Dashboard"}
            </Link>
          ) : (
            <>
              <Link to="/login" className="rounded-xl px-3 py-2 text-sm font-semibold text-ink hover:bg-paper">
                Log in
              </Link>
              <Link to="/register" className="btn-gradient rounded-xl px-4 py-2 text-sm font-semibold">
                Sign up
              </Link>
            </>
          )}
        </div>
        <button className="nav-phone rounded-xl border border-line p-2" onClick={() => setOpen((v) => !v)} aria-label="Menu">
          {open ? <Glyph icon={glyph.close} className="size-5" /> : <Glyph icon={glyph.menu} className="size-5 text-[#5b4cdb]" />}
        </button>
      </div>
      {open ? (
        <div className="nav-phone space-y-1 border-t border-line px-4 py-3">
          {LINKS.map((l) => (
            <a key={l.href} href={l.href} className="block rounded-xl px-3 py-2 text-sm font-medium" onClick={() => setOpen(false)}>
              {l.label}
            </a>
          ))}
          {user ? (
            <Link to={home} className="block rounded-xl px-3 py-2 text-sm font-semibold text-primary" onClick={() => setOpen(false)}>
              {user.role === "admin" ? "Admin" : "Dashboard"}
            </Link>
          ) : (
            <>
              <Link to="/login" className="block rounded-xl px-3 py-2 text-sm" onClick={() => setOpen(false)}>
                Log in
              </Link>
              <Link to="/register" className="block rounded-xl px-3 py-2 text-sm font-semibold text-primary" onClick={() => setOpen(false)}>
                Sign up
              </Link>
            </>
          )}
        </div>
      ) : null}
    </header>
  );
}

export function PublicFooter() {
  const brand = useStore((s) => s.settings.brand);
  const [blurb, setBlurb] = useState("");
  useEffect(() => {
    let live = true;
    publicPage({ data: { slug: "footer" } })
      .then((page) => {
        if (live && page?.html) setBlurb(page.html);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return (
    <footer className="mt-auto border-t border-line bg-deep text-on-deep">
      <div className="mx-auto grid max-w-6xl gap-8 px-4 py-10 sm:grid-cols-3">
        <div>
          <Logo />
          <div className="mt-3 text-sm font-medium text-on-deep/80 [&_.cms-copy]:text-on-deep/80">
            {blurb ? <CmsHtml html={blurb} /> : <p>Virtual numbers, data and digital services. Wallet in naira. Servers stay separate.</p>}
          </div>
        </div>
        <div>
          <p className="text-sm font-semibold">Help</p>
          <div className="mt-3 flex flex-col gap-2 text-sm">
            <Link to="/faq" className="hover:underline">FAQ</Link>
            <a href={supportChatUrl()} target="_blank" rel="noopener noreferrer" className="hover:underline">Support</a>
            <Link to="/help" className="hover:underline">Help</Link>
            <Link to="/how" className="hover:underline">How it works</Link>
            <Link to="/community" className="hover:underline">Community</Link>
          </div>
        </div>
        <div>
          <p className="text-sm font-semibold">Legal</p>
          <div className="mt-3 flex flex-col gap-2 text-sm">
            <Link to="/about" className="hover:underline">About</Link>
            <Link to="/terms" className="hover:underline">Terms</Link>
            <Link to="/privacy" className="hover:underline">Privacy</Link>
            <Link to="/refund" className="hover:underline">Refunds</Link>
            <Link to="/notices" className="hover:underline">Notices</Link>
          </div>
        </div>
      </div>
      <p className="border-t border-on-deep/15 px-4 py-4 text-center text-xs text-on-deep/70">© {new Date().getFullYear()} {brand || "VeriLogs"}. All rights reserved.</p>
    </footer>
  );
}

export function PublicFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-paper">
      <PublicHeader />
      <AnnounceBar />
      <main className="flex-1">{children}</main>
      <PublicFooter />
    </div>
  );
}
