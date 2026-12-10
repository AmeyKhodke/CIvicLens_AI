'use client';

import { useState, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Sidebar from "./Sidebar";
import { clearAuthToken, getAuthToken, getTokenRole } from "@/lib/api";

const PUBLIC_ROUTES = ['/login', '/citizen/login'];

export default function MainLayout({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [userRole, setUserRole] = useState<string | null>(null);
  const pathname = usePathname();
  const router = useRouter();
  const isPublicRoute = PUBLIC_ROUTES.includes(pathname);
  const isCitizenRoute = pathname.startsWith('/citizen');

  useEffect(() => {
    setMounted(true);

    const syncAuth = () => {
      const token = getAuthToken();
      const authed = !!token;
      const role = getTokenRole();
      setIsAuthenticated(authed);
      setUserRole(role);

      if (!authed && !isPublicRoute) {
        router.replace(isCitizenRoute ? '/citizen/login' : '/login');
        return;
      }
      if (authed) {
        if (role === 'citizen') {
          if (pathname !== '/citizen') {
            router.replace('/citizen');
          }
        } else {
          if (isPublicRoute) {
            router.replace('/');
          } else if (pathname === '/citizen') {
            router.replace('/reports');
          }
        }
      }
    };

    syncAuth();

    // ── Idle Session Timeout (Auto-logout on 30 min inactivity) ──
    const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (getAuthToken()) {
        const curRole = getTokenRole();
        idleTimer = setTimeout(() => {
          clearAuthToken();
          alert('Security Alert: Your session timed out due to 30 minutes of inactivity.');
          router.replace(curRole === 'citizen' ? '/citizen/login' : '/login');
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
  }, [pathname, isPublicRoute, isCitizenRoute, router]);

  // Before mounting, do not flash protected dashboard UI
  if (!mounted) {
    if (isPublicRoute) {
      return <div style={{ background: '#070d18', minHeight: '100vh' }}>{children}</div>;
    }
    return <div style={{ background: '#0a1628', minHeight: '100vh' }} />;
  }

  // Unauthenticated access to protected route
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

  // Dedicated unauthenticated route (/login or /citizen/login)
  if (!isAuthenticated && isPublicRoute) {
    return <>{children}</>;
  }

  // Block confidential government pages from CITIZEN role immediately while redirecting
  if (isAuthenticated && userRole === 'citizen' && pathname !== '/citizen') {
    return (
      <div style={{ background: '#0a1628', minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
        <p style={{ fontSize: 14 }}>Redirecting to Citizen Grievance Portal...</p>
      </div>
    );
  }

  // Authenticated user on /login or /citizen/login while redirecting
  if (isAuthenticated && isPublicRoute) {
    return (
      <div style={{ background: '#0a1628', minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
        <p style={{ fontSize: 14 }}>Redirecting to workspace...</p>
      </div>
    );
  }

  // Dashboard layout for authenticated users (Sidebar automatically isolates Citizen links)
  return (
    <div style={{ display: 'flex', height: '100vh', overflow: 'hidden' }}>
      <Sidebar />
      <main style={{ marginLeft: 260, flex: 1, height: '100vh', overflow: 'hidden', background: '#0a1628', display: 'flex', flexDirection: 'column' }}>
        {children}
      </main>
    </div>
  );
}
