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

  const isHome = pathname === '/';
  const isDocuments = pathname === '/documents' || pathname.startsWith('/documents/');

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
          <Link className="sidebar-item" href="/" data-active={isHome ? 'true' : 'false'}>
            <MessageSquarePlus aria-hidden />
            New chat
          </Link>
          <button type="button" className="sidebar-item" disabled>
            <Search aria-hidden />
            Search
          </button>
          <Link
            className="sidebar-item"
            href="/documents"
            data-active={isDocuments ? 'true' : 'false'}
          >
            <Sparkles aria-hidden />
            Documents
          </Link>
          <button type="button" className="sidebar-item" disabled>
            <History aria-hidden />
            History
          </button>
        </nav>

        <div className="sidebar-foot">
          <button type="button" className="sidebar-item" disabled>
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

      <div className="main-stage" data-layout={isDocuments ? 'docs' : 'home'}>
        {children}
      </div>
    </div>
  );
}
