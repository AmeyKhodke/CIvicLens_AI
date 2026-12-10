'use client';

import { useState, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Sidebar from "./Sidebar";
import { clearAuthToken, getAuthToken } from "@/lib/api";

const PUBLIC_ROUTES = ['/login'];

export default function MainLayout({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const pathname = usePathname();
  const router = useRouter();
  const isPublicRoute = PUBLIC_ROUTES.includes(pathname);

  useEffect(() => {
    setMounted(true);

    const syncAuth = () => {
      const token = getAuthToken();
      const authed = !!token;
      setIsAuthenticated(authed);

      if (!authed && !isPublicRoute) {
        router.replace('/login');
      } else if (authed && isPublicRoute) {
        router.replace('/');
      }
    };

    syncAuth();

    // ── Idle Session Timeout (Auto-logout on 30 min inactivity) ──
    const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (getAuthToken()) {
        idleTimer = setTimeout(() => {
          clearAuthToken();
          alert('Security Alert: Your session timed out due to 30 minutes of inactivity.');
          router.replace('/login');
        }, IDLE_TIMEOUT_MS);
      }
    };

    const activityEvents = ['mousedown', 'keydown', 'scroll', 'touchstart'];
    activityEvents.forEach(evt => window.addEventListener(evt, resetIdleTimer, { passive: true }));
    resetIdleTimer();

    window.addEventListener('storage', syncAuth);
    window.addEventListener('auth-change', syncAuth);

    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      activityEvents.forEach(evt => window.removeEventListener(evt, resetIdleTimer));
      window.removeEventListener('storage', syncAuth);
      window.removeEventListener('auth-change', syncAuth);
    };
  }, [pathname, isPublicRoute, router]);

  // Before mounting, do not flash protected dashboard UI
  if (!mounted) {
    if (isPublicRoute) {
      return <div style={{ background: '#070d18', minHeight: '100vh' }}>{children}</div>;
    }
    return <div style={{ background: '#0a1628', minHeight: '100vh' }} />;
  }

  // If user is not authenticated and trying to access a protected page, show loading while redirecting to /login
  if (!isAuthenticated && !isPublicRoute) {
    return (
      <div style={{ background: '#0a1628', minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: 24, marginBottom: 12 }}>🔒</div>
          <p style={{ fontSize: 14 }}>Authenticating... redirecting to login</p>
        </div>
      </div>
    );
  }

  // Dedicated unauthenticated route (/login)
  if (!isAuthenticated && isPublicRoute) {
    return <>{children}</>;
  }

  // Authenticated user on /login while redirecting to /
  if (isAuthenticated && isPublicRoute) {
    return (
      <div style={{ background: '#0a1628', minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
        <p style={{ fontSize: 14 }}>Redirecting to dashboard...</p>
      </div>
    );
  }

  // Dashboard layout for authenticated users
  return (
    <div style={{ display: 'flex', height: '100vh', overflow: 'hidden' }}>
      <Sidebar />
      <main style={{ marginLeft: 260, flex: 1, height: '100vh', overflow: 'hidden', background: '#0a1628', display: 'flex', flexDirection: 'column' }}>
        {children}
      </main>
    </div>
  );
}
