import type { ReactNode } from 'react';
import { History, MessageSquarePlus, Search, Settings, Sparkles } from 'lucide-react';

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="app-frame">
      <aside className="sidebar" aria-label="DocuLens navigation">
        <a className="sidebar-brand" href="/">
          <span className="sidebar-mark" aria-hidden>
            DL
          </span>
          <span className="sidebar-wordmark">DocuLens</span>
        </a>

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
          <p className="sidebar-meta">Local foundation — chat comes later</p>
        </div>
      </aside>

      <div className="main-stage">{children}</div>
    </div>
  );
}
