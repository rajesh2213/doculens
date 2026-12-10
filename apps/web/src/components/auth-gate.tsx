'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useSession } from '@/hooks/use-auth';

const AUTH_ROUTES = new Set(['/login', '/register']);

export function AuthGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { data: user, isLoading, isFetched } = useSession();

  const isAuthRoute = AUTH_ROUTES.has(pathname);

  useEffect(() => {
    if (!isFetched) return;

    if (!user && !isAuthRoute) {
      router.replace('/login');
      return;
    }

    if (user && isAuthRoute) {
      router.replace('/');
    }
  }, [user, isFetched, isAuthRoute, router]);

  if (isLoading || !isFetched) {
    return (
      <div className="auth-loading" role="status" aria-live="polite">
        Checking session…
      </div>
    );
  }

  if (!user && !isAuthRoute) {
    return (
      <div className="auth-loading" role="status" aria-live="polite">
        Redirecting to sign in…
      </div>
    );
  }

  if (user && isAuthRoute) {
    return (
      <div className="auth-loading" role="status" aria-live="polite">
        Redirecting…
      </div>
    );
  }

  return <>{children}</>;
}
