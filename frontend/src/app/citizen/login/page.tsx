'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import api, { clearAuthToken, getAuthToken, getTokenRole, setAuthToken } from '@/lib/api';
import {
  ShieldCheck,
  Lock,
  User,
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Landmark,
  ArrowLeft,
} from 'lucide-react';

type AuthMode = 'login' | 'register' | 'forgot' | 'reset';

export default function CitizenLoginPage() {
  const router = useRouter();
  const [checkingSession, setCheckingSession] = useState(true);
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [showPassword, setShowPassword] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authSuccess, setAuthSuccess] = useState('');

  const [loginForm, setLoginForm] = useState({ username: '', password: '' });
  const [registerForm, setRegisterForm] = useState({
    full_name: '',
    username: '',
    email: '',
    password: '',
    contact: '',
    ward_or_location: '',
  });
  const [forgotIdentifier, setForgotIdentifier] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');

  useEffect(() => {
    const token = getAuthToken();
    if (token) {
      router.replace(getTokenRole() === 'citizen' ? '/citizen' : '/');
      return;
    }
    setCheckingSession(false);
  }, [router]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthSuccess('');
    setAuthLoading(true);
    try {
      const res = await api.login(loginForm.username, loginForm.password);
      const roleVal = res?.user?.role?.toLowerCase();
      if (roleVal !== 'citizen') {
        clearAuthToken();
        setAuthError('This gateway is for Citizen accounts. Please sign in via the Official Government Portal.');
        setAuthLoading(false);
        return;
      }
      setAuthToken(res.access_token);
      router.replace('/citizen');
    } catch (err: any) {
      setAuthError(err.message || 'Sign in failed. Please check credentials.');
      setAuthLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthSuccess('');
    setAuthLoading(true);
    try {
      await api.citizenRegister(registerForm);
      setAuthSuccess('Citizen account created! Please sign in with your username and password.');
      setAuthMode('login');
      setLoginForm({ username: registerForm.username, password: '' });
      setRegisterForm({
        full_name: '',
        username: '',
        email: '',
        password: '',
        contact: '',
        ward_or_location: '',
      });
    } catch (err: any) {
      setAuthError(err.message || 'Registration failed.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotIdentifier.trim()) return;
    setAuthError('');
    setAuthSuccess('');
    setAuthLoading(true);
    try {
      const res = await api.forgotPassword(forgotIdentifier);
      setAuthSuccess(res.message + (res.demo_reset_code ? ` (Code: ${res.demo_reset_code})` : ''));
      if (res.demo_reset_code) setResetCode(res.demo_reset_code);
      setAuthMode('reset');
    } catch (err: any) {
      setAuthError(err.message || 'Failed to request password reset.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthSuccess('');
    setAuthLoading(true);
    try {
      const res = await api.resetPassword({
        username_or_email: forgotIdentifier,
        reset_code: resetCode,
        new_password: newPassword,
      });
      setAuthSuccess(res.message);
      setTimeout(() => {
        setAuthMode('login');
        setLoginForm({ username: forgotIdentifier, password: '' });
      }, 1200);
    } catch (err: any) {
      setAuthError(err.message || 'Failed to reset password.');
    } finally {
      setAuthLoading(false);
    }
  };

  if (checkingSession) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#070d18', color: '#94a3b8' }}>
        Verifying session...
      </div>
    );
  }

  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'radial-gradient(ellipse at 50% 20%, #0f292e 0%, #070d18 70%, #030712 100%)',
      padding: '24px',
    }}>
      <div className="glass-card animate-slide-up" style={{ padding: '36px 40px', width: 470, maxWidth: '100%', borderRadius: 24, border: '1px solid rgba(16,185,129,0.28)', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.6)' }}>
        <div style={{ textAlign: 'center', marginBottom: 22 }}>
          <div style={{ width: 56, height: 56, borderRadius: 16, background: 'rgba(16,185,129,0.14)', border: '1px solid rgba(16,185,129,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 12px', color: '#34d399' }}>
            <Landmark size={26} />
          </div>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: '#34d399', margin: '0 0 4px', letterSpacing: '-0.02em' }}>
            Citizen Grievance Portal
          </h1>
          <p style={{ color: '#94a3b8', fontSize: 13, margin: 0 }}>
            CivicLens AI Public Services · Submit &amp; Track Civic Complaints
          </p>
        </div>

        {/* Mode Switcher */}
        <div style={{ display: 'flex', background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: 4, marginBottom: 20, border: '1px solid rgba(255,255,255,0.06)' }}>
          <button
            type="button"
            onClick={() => { setAuthMode('login'); setAuthError(''); setAuthSuccess(''); }}
            style={{
              flex: 1, padding: '8px 0', borderRadius: 8, fontSize: 13, fontWeight: 600, border: 'none', cursor: 'pointer',
              background: authMode === 'login' ? 'linear-gradient(135deg, #10b981, #34d399)' : 'transparent',
              color: authMode === 'login' ? '#052e16' : '#94a3b8',
            }}
          >
            Citizen Sign In
          </button>
          <button
            type="button"
            onClick={() => { setAuthMode('register'); setAuthError(''); setAuthSuccess(''); }}
            style={{
              flex: 1, padding: '8px 0', borderRadius: 8, fontSize: 13, fontWeight: 600, border: 'none', cursor: 'pointer',
              background: authMode === 'register' ? 'linear-gradient(135deg, #10b981, #34d399)' : 'transparent',
              color: authMode === 'register' ? '#052e16' : '#94a3b8',
            }}
          >
            New Citizen Signup
          </button>
        </div>

        {/* Isolation Assurance Banner */}
        <div style={{ marginBottom: 18, padding: '10px 14px', background: 'rgba(16,185,129,0.07)', borderRadius: 12, border: '1px solid rgba(16,185,129,0.22)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <ShieldCheck size={18} color="#34d399" style={{ flexShrink: 0 }} />
          <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.4 }}>
            <span style={{ fontWeight: 700, color: '#34d399' }}>Private Citizen Account:</span> View only your own grievances, AI-routed departments, and live resolution status.
          </div>
        </div>

        {authError && (
          <div style={{ padding: '10px 14px', borderRadius: 10, background: 'rgba(244,63,94,0.12)', border: '1px solid rgba(244,63,94,0.25)', color: '#fb7185', fontSize: 12.5, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertCircle size={16} style={{ flexShrink: 0 }} /> {authError}
          </div>
        )}
        {authSuccess && (
          <div style={{ padding: '10px 14px', borderRadius: 10, background: 'rgba(16,185,129,0.12)', border: '1px solid rgba(16,185,129,0.25)', color: '#34d399', fontSize: 12.5, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
            <CheckCircle2 size={16} style={{ flexShrink: 0 }} /> {authSuccess}
          </div>
        )}

        {authMode === 'login' && (
          <form onSubmit={handleLogin}>
            <div style={{ marginBottom: 14, position: 'relative' }}>
              <input
                className="input-field"
                placeholder="Citizen username or email"
                value={loginForm.username}
                onChange={e => setLoginForm({ ...loginForm, username: e.target.value })}
                style={{ height: 46, fontSize: 13.5, borderRadius: 12, paddingLeft: 38 }}
                required
              />
              <User size={16} style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)', color: '#64748b' }} />
            </div>

            <div style={{ marginBottom: 16, position: 'relative' }}>
              <input
                className="input-field"
                type={showPassword ? 'text' : 'password'}
                placeholder="Password"
                value={loginForm.password}
                onChange={e => setLoginForm({ ...loginForm, password: e.target.value })}
                style={{ height: 46, fontSize: 13.5, borderRadius: 12, paddingLeft: 38, paddingRight: 40 }}
                required
              />
              <Lock size={16} style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)', color: '#64748b' }} />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: 'none', color: '#64748b', cursor: 'pointer' }}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 18 }}>
              <button
                type="button"
                onClick={() => { setAuthMode('forgot'); setAuthError(''); setAuthSuccess(''); }}
                style={{ background: 'transparent', border: 'none', color: '#34d399', fontSize: 12, cursor: 'pointer', padding: 0 }}
              >
                Forgot Password?
              </button>
            </div>

            <button type="submit" disabled={authLoading} style={{ width: '100%', height: 46, borderRadius: 12, fontSize: 14, fontWeight: 700, border: 'none', cursor: 'pointer', background: 'linear-gradient(135deg, #10b981, #34d399)', color: '#052e16' }}>
              {authLoading ? 'Signing in...' : 'Sign In to Citizen Portal'}
            </button>
          </form>
        )}

        {authMode === 'register' && (
          <form onSubmit={handleRegister}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
              <input className="input-field" placeholder="Full Name *" required value={registerForm.full_name} onChange={e => setRegisterForm({ ...registerForm, full_name: e.target.value })} style={{ height: 42, fontSize: 13 }} />
              <input className="input-field" placeholder="Username *" required value={registerForm.username} onChange={e => setRegisterForm({ ...registerForm, username: e.target.value })} style={{ height: 42, fontSize: 13 }} />
            </div>
            <div style={{ marginBottom: 10 }}>
              <input className="input-field" type="email" placeholder="Email Address *" required value={registerForm.email} onChange={e => setRegisterForm({ ...registerForm, email: e.target.value })} style={{ height: 42, fontSize: 13 }} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
              <input className="input-field" type="password" placeholder="Password (min 6) *" required value={registerForm.password} onChange={e => setRegisterForm({ ...registerForm, password: e.target.value })} style={{ height: 42, fontSize: 13 }} />
              <input className="input-field" placeholder="Phone / Contact" value={registerForm.contact} onChange={e => setRegisterForm({ ...registerForm, contact: e.target.value })} style={{ height: 42, fontSize: 13 }} />
            </div>
            <div style={{ marginBottom: 18 }}>
              <input className="input-field" placeholder="Ward / Locality (e.g. Ward 4, Station Road)" value={registerForm.ward_or_location} onChange={e => setRegisterForm({ ...registerForm, ward_or_location: e.target.value })} style={{ height: 42, fontSize: 13 }} />
            </div>
            <button type="submit" disabled={authLoading} style={{ width: '100%', height: 46, borderRadius: 12, fontSize: 14, fontWeight: 700, border: 'none', cursor: 'pointer', background: 'linear-gradient(135deg, #10b981, #34d399)', color: '#052e16' }}>
              {authLoading ? 'Creating Citizen Account...' : 'Create Citizen Account'}
            </button>
          </form>
        )}

        {authMode === 'forgot' && (
          <form onSubmit={handleForgotPassword}>
            <p style={{ color: '#94a3b8', fontSize: 13, lineHeight: 1.5, marginBottom: 14 }}>
              Enter your registered citizen username or email to get a verification code.
            </p>
            <input className="input-field" placeholder="Username or email" required value={forgotIdentifier} onChange={e => setForgotIdentifier(e.target.value)} style={{ height: 44, marginBottom: 14 }} />
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="btn-secondary" onClick={() => setAuthMode('login')} style={{ flex: 1 }}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={authLoading} style={{ flex: 2 }}>Get Reset Code</button>
            </div>
          </form>
        )}

        {authMode === 'reset' && (
          <form onSubmit={handleResetPassword}>
            <input className="input-field" placeholder="Reset Verification Code" required value={resetCode} onChange={e => setResetCode(e.target.value)} style={{ height: 42, marginBottom: 10 }} />
            <input className="input-field" type="password" placeholder="New Password" required value={newPassword} onChange={e => setNewPassword(e.target.value)} style={{ height: 42, marginBottom: 16 }} />
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="btn-secondary" onClick={() => setAuthMode('login')} style={{ flex: 1 }}>Back</button>
              <button type="submit" className="btn-primary" disabled={authLoading} style={{ flex: 2 }}>Set New Password</button>
            </div>
          </form>
        )}

        <div style={{ marginTop: 18 }}>
          <button
            type="button"
            onClick={() => router.push('/login')}
            className="btn-secondary"
            style={{ width: '100%', fontSize: 12.5, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
          >
            <ArrowLeft size={14} /> Official Government Staff Login
          </button>
        </div>
      </div>
    </div>
  );
}
