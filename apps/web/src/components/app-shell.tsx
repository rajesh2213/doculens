'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import {
  History,
  LoaderCircle,
  LogOut,
  MessageSquarePlus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useLogout, useSession } from '@/hooks/use-auth';
import {
  useConversations,
  useCreateConversation,
  useDeleteConversation,
} from '@/hooks/use-conversations';

const AUTH_ROUTES = new Set(['/login', '/register']);

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const isAuthRoute = AUTH_ROUTES.has(pathname);
  const { data: user } = useSession();
  const logout = useLogout();
  const conversations = useConversations();
  const create = useCreateConversation();
  const remove = useDeleteConversation();

  const isHome = pathname === '/';
  const isDocuments = pathname === '/documents' || pathname.startsWith('/documents/');
  const isChat = pathname.startsWith('/chat/');

  if (isAuthRoute) {
    return <div className="auth-frame">{children}</div>;
  }

  async function startNewChat() {
    const created = await create.mutateAsync({});
    router.push(`/chat/${created.conversation.id}`);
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
          <button
            type="button"
            className="sidebar-item"
            data-active={isHome ? 'true' : 'false'}
            onClick={() => void startNewChat()}
            disabled={create.isPending}
          >
            <MessageSquarePlus aria-hidden />
            New chat
          </button>
          <Link
            className="sidebar-item"
            href="/documents"
            data-active={isDocuments ? 'true' : 'false'}
          >
            <Sparkles aria-hidden />
            Documents
          </Link>
        </nav>

        <div className="sidebar-history" aria-label="Conversation history">
          <p className="sidebar-history-label">
            <History aria-hidden />
            History
          </p>
          {conversations.isLoading ? (
            <p className="sidebar-meta">
              <LoaderCircle className="spin" aria-hidden /> Loading…
            </p>
          ) : null}
          {conversations.data?.conversations.length === 0 ? (
            <p className="sidebar-meta">No conversations yet</p>
          ) : null}
          <ul className="sidebar-history-list">
            {conversations.data?.conversations.map((conversation) => {
              const active = pathname === `/chat/${conversation.id}`;
              return (
                <li key={conversation.id} className="sidebar-history-row">
                  <Link
                    className="sidebar-item sidebar-history-link"
                    href={`/chat/${conversation.id}`}
                    data-active={active || (isChat && active) ? 'true' : 'false'}
                  >
                    <span className="sidebar-history-title">
                      {conversation.title?.trim() || 'Untitled chat'}
                    </span>
                  </Link>
                  <button
                    type="button"
                    className="sidebar-history-delete"
                    aria-label="Delete conversation"
                    onClick={() => {
                      void remove.mutateAsync(conversation.id).then(() => {
                        if (pathname === `/chat/${conversation.id}`) {
                          router.push('/');
                        }
                      });
                    }}
                  >
                    <Trash2 aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="sidebar-foot">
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
