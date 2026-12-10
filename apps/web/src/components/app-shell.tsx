'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { History, LogOut, MessageSquarePlus, Search, Settings, Sparkles } from 'lucide-react';
import { useLogout, useSession } from '@/hooks/use-auth';

const AUTH_ROUTES = new Set(['/login', '/register']);

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const isAuthRoute = AUTH_ROUTES.has(pathname);
  const { data: user } = useSession();
  const logout = useLogout();

  if (isAuthRoute) {
    return <div className="auth-frame">{children}</div>;
  }

  return (
    <div className="app-frame">
      <aside className="sidebar" aria-label="DocuLens navigation">
        <Link className="sidebar-brand" href="/">
          <span className="sidebar-mark" aria-hidden>
            DL
          </span>
          <span className="sidebar-wordmark">DocuLens</span>
        </Link>

        <nav className="sidebar-nav" aria-label="Primary">
          <button type="button" className="sidebar-item" data-active="true">
            <MessageSquarePlus aria-hidden />
            New chat
          </button>
          <button type="button" className="sidebar-item">
            <Search aria-hidden />
            Search
          </button>
          <button type="button" className="sidebar-item">
            <Sparkles aria-hidden />
            Documents
          </button>
          <button type="button" className="sidebar-item">
            <History aria-hidden />
            History
          </button>
        </nav>

        <div className="sidebar-foot">
          <button type="button" className="sidebar-item">
            <Settings aria-hidden />
            Settings
          </button>

          {user ? (
            <div className="sidebar-user">
              <p className="sidebar-user-email" title={user.email}>
                {user.name?.trim() || user.email}
              </p>
              <button
                type="button"
                className="sidebar-item"
                onClick={() => logout.mutate()}
                disabled={logout.isPending}
              >
                <LogOut aria-hidden />
                {logout.isPending ? 'Signing out…' : 'Sign out'}
              </button>
            </div>
          ) : (
            <p className="sidebar-meta">Sign in to continue</p>
          )}
        </div>
      </aside>

      <div className="main-stage">{children}</div>
    </div>
  );
}
