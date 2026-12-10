'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import api, { getAuthToken, getTokenRole, setAuthToken } from '@/lib/api';
import {
  ShieldCheck,
  Lock,
  User,
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
} from 'lucide-react';

type AuthMode = 'login' | 'register' | 'forgot' | 'reset';

export default function LoginPage() {
  const router = useRouter();
  const [checkingSession, setCheckingSession] = useState(true);
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [showPassword, setShowPassword] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authSuccess, setAuthSuccess] = useState('');

  const [loginForm, setLoginForm] = useState({ username: '', password: '' });

  const [registerForm, setRegisterForm] = useState({
    username: '',
    email: '',
    password: '',
    full_name: '',
    designation: '',
    department: '',
    role: 'secretary',
    contact: '',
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
      setAuthToken(res.access_token);
      const roleVal = res?.user?.role?.toLowerCase();
      router.replace(roleVal === 'citizen' ? '/citizen' : '/');
    } catch (err: any) {
      setAuthError(err.message || 'Login failed. Please check credentials.');
      setAuthLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthSuccess('');
    setAuthLoading(true);
    try {
      await api.register(registerForm);
      setAuthSuccess('Account registered successfully! Please sign in with your credentials.');
      setAuthMode('login');
      setLoginForm({ username: registerForm.username, password: '' });
      setRegisterForm({
        username: '',
        email: '',
        password: '',
        full_name: '',
        designation: '',
        department: '',
        role: 'secretary',
        contact: '',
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
      setAuthSuccess(res.message + (res.demo_reset_code ? ` (Demo Code: ${res.demo_reset_code})` : ''));
      if (res.demo_reset_code) {
        setResetCode(res.demo_reset_code);
      }
      setAuthMode('reset');
    } catch (err: any) {
      setAuthError(err.message || 'Failed to process password request.');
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
        setLoginForm({ username: forgotIdentifier, password: newPassword });
      }, 1500);
    } catch (err: any) {
      setAuthError(err.message || 'Failed to reset password.');
    } finally {
      setAuthLoading(false);
    }
  };

  if (checkingSession) {
    return (
      <div style={{ minHeight: '100vh', background: '#070d18', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
        <p style={{ fontSize: 13 }}>Checking session...</p>
      </div>
    );
  }

  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'radial-gradient(ellipse at 50% 20%, #112240 0%, #070d18 70%, #030712 100%)',
      padding: '24px',
    }}>
      <div
        className="glass-card animate-slide-up"
        style={{
          padding: '36px 40px',
          width: 460,
          maxWidth: '100%',
          borderRadius: 24,
          border: '1px solid rgba(212,168,67,0.25)',
          boxShadow: '0 25px 50px -12px rgba(0,0,0,0.6)',
        }}
      >
        {/* Header Brand */}
        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          <div style={{
            width: 56, height: 56, borderRadius: 16,
            background: 'rgba(212,168,67,0.12)', border: '1px solid rgba(212,168,67,0.25)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 28, margin: '0 auto 12px',
          }}>
            🏛️
          </div>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: '#f0d078', margin: '0 0 4px', letterSpacing: '-0.02em' }}>
            CivicLens AI
          </h1>
          <p style={{ color: '#94a3b8', fontSize: 13, margin: 0 }}>
            AI Intelligence & Governance Co-Pilot Platform
          </p>
        </div>

        {/* Mode Switcher Tabs */}
        <div style={{
          display: 'flex', background: 'rgba(255,255,255,0.03)',
          borderRadius: 12, padding: 4, marginBottom: 24,
          border: '1px solid rgba(255,255,255,0.06)',
        }}>
          <button
            type="button"
            onClick={() => { setAuthMode('login'); setAuthError(''); setAuthSuccess(''); }}
            style={{
              flex: 1, padding: '8px 0', borderRadius: 8, fontSize: 13, fontWeight: 600, border: 'none', cursor: 'pointer',
              background: authMode === 'login' ? 'linear-gradient(135deg, #d4a843, #e4bc5a)' : 'transparent',
              color: authMode === 'login' ? '#0a1628' : '#94a3b8', transition: 'all 0.2s',
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => { setAuthMode('register'); setAuthError(''); setAuthSuccess(''); }}
            style={{
              flex: 1, padding: '8px 0', borderRadius: 8, fontSize: 13, fontWeight: 600, border: 'none', cursor: 'pointer',
              background: authMode === 'register' ? 'linear-gradient(135deg, #d4a843, #e4bc5a)' : 'transparent',
              color: authMode === 'register' ? '#0a1628' : '#94a3b8', transition: 'all 0.2s',
            }}
          >
            Register
          </button>
        </div>

        {/* Official Security Notice */}
        <div style={{
          marginBottom: 20, padding: '10px 14px',
          background: 'rgba(212,168,67,0.06)', borderRadius: 12,
          border: '1px solid rgba(212,168,67,0.2)',
          display: 'flex', alignItems: 'center', gap: 10,
        }}>
          <ShieldCheck size={18} color="#f0d078" style={{ flexShrink: 0 }} />
          <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.4 }}>
            <span style={{ fontWeight: 700, color: '#f0d078' }}>Restricted Access:</span> Enter your authorized government credentials to access confidential records.
          </div>
        </div>

        {/* Feedback Messages */}
        {authError && (
          <div style={{
            padding: '10px 14px', borderRadius: 10,
            background: 'rgba(244,63,94,0.12)', border: '1px solid rgba(244,63,94,0.25)',
            color: '#fb7185', fontSize: 12.5, marginBottom: 16,
            display: 'flex', alignItems: 'center', gap: 8,
          }}>
            <AlertCircle size={16} style={{ flexShrink: 0 }} /> {authError}
          </div>
        )}
        {authSuccess && (
          <div style={{
            padding: '10px 14px', borderRadius: 10,
            background: 'rgba(16,185,129,0.12)', border: '1px solid rgba(16,185,129,0.25)',
            color: '#34d399', fontSize: 12.5, marginBottom: 16,
            display: 'flex', alignItems: 'center', gap: 8,
          }}>
            <CheckCircle2 size={16} style={{ flexShrink: 0 }} /> {authSuccess}
          </div>
        )}

        {/* Form: Sign In */}
        {authMode === 'login' && (
          <form onSubmit={handleLogin}>
            <div style={{ marginBottom: 14, position: 'relative' }}>
              <input
                className="input-field"
                placeholder="Username or official email"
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

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 20 }}>
              <button
                type="button"
                onClick={() => { setAuthMode('forgot'); setAuthError(''); setAuthSuccess(''); }}
                style={{ background: 'transparent', border: 'none', color: '#f0d078', fontSize: 12, cursor: 'pointer', padding: 0 }}
              >
                Forgot Password?
              </button>
            </div>

            <button type="submit" className="btn-primary" disabled={authLoading} style={{ width: '100%', height: 46, borderRadius: 12, fontSize: 14, fontWeight: 700 }}>
              {authLoading ? 'Authenticating...' : 'Sign In'}
            </button>
          </form>
        )}

        {/* Form: Register */}
        {authMode === 'register' && (
          <form onSubmit={handleRegister}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
              <input
                className="input-field"
                placeholder="Full Name"
                required
                value={registerForm.full_name}
                onChange={e => setRegisterForm({ ...registerForm, full_name: e.target.value })}
                style={{ height: 42, fontSize: 13, borderRadius: 10 }}
              />
              <input
                className="input-field"
                placeholder="Username"
                required
                value={registerForm.username}
                onChange={e => setRegisterForm({ ...registerForm, username: e.target.value })}
                style={{ height: 42, fontSize: 13, borderRadius: 10 }}
              />
            </div>

            <div style={{ marginBottom: 10 }}>
              <input
                className="input-field"
                type="email"
                placeholder="Official Email (@gov.in)"
                required
                value={registerForm.email}
                onChange={e => setRegisterForm({ ...registerForm, email: e.target.value })}
                style={{ height: 42, fontSize: 13, borderRadius: 10 }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
              <input
                className="input-field"
                type="password"
                placeholder="Password (min 6)"
                required
                value={registerForm.password}
                onChange={e => setRegisterForm({ ...registerForm, password: e.target.value })}
                style={{ height: 42, fontSize: 13, borderRadius: 10 }}
              />
              <select
                className="input-field"
                value={registerForm.role}
                onChange={e => setRegisterForm({ ...registerForm, role: e.target.value })}
                style={{ height: 42, fontSize: 13, borderRadius: 10 }}
              >
                <option value="secretary" style={{ background: '#0a1628' }}>Secretary</option>
                <option value="dept_head" style={{ background: '#0a1628' }}>Department Head</option>
                <option value="leader" style={{ background: '#0a1628' }}>Public Leader (Read-Only)</option>
              </select>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 20 }}>
              <input
                className="input-field"
                placeholder="Designation"
                value={registerForm.designation}
                onChange={e => setRegisterForm({ ...registerForm, designation: e.target.value })}
                style={{ height: 42, fontSize: 13, borderRadius: 10 }}
              />
              <input
                className="input-field"
                placeholder="Department"
                value={registerForm.department}
                onChange={e => setRegisterForm({ ...registerForm, department: e.target.value })}
                style={{ height: 42, fontSize: 13, borderRadius: 10 }}
              />
            </div>

            <button type="submit" className="btn-primary" disabled={authLoading} style={{ width: '100%', height: 46, borderRadius: 12, fontSize: 14, fontWeight: 700 }}>
              {authLoading ? 'Creating Account...' : 'Create Account'}
            </button>
          </form>
        )}

        {/* Form: Forgot Password */}
        {authMode === 'forgot' && (
          <form onSubmit={handleForgotPassword}>
            <p style={{ color: '#94a3b8', fontSize: 13, lineHeight: 1.5, marginBottom: 16 }}>
              Enter your username or registered email address to receive a secure password recovery code.
            </p>
            <div style={{ marginBottom: 16 }}>
              <input
                className="input-field"
                placeholder="Username or email"
                required
                value={forgotIdentifier}
                onChange={e => setForgotIdentifier(e.target.value)}
                style={{ height: 44, fontSize: 13.5, borderRadius: 10 }}
              />
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="btn-secondary" onClick={() => setAuthMode('login')} style={{ flex: 1 }}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={authLoading} style={{ flex: 2 }}>
                {authLoading ? 'Verifying...' : 'Get Reset Code'}
              </button>
            </div>
          </form>
        )}

        {/* Form: Reset Password */}
        {authMode === 'reset' && (
          <form onSubmit={handleResetPassword}>
            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 11, color: '#94a3b8', display: 'block', marginBottom: 4 }}>Reset Verification Code</label>
              <input
                className="input-field"
                placeholder="e.g. CIVIC-1234"
                required
                value={resetCode}
                onChange={e => setResetCode(e.target.value)}
                style={{ height: 42, fontSize: 13, borderRadius: 10 }}
              />
            </div>
            <div style={{ marginBottom: 20 }}>
              <label style={{ fontSize: 11, color: '#94a3b8', display: 'block', marginBottom: 4 }}>New Password (min 6 chars)</label>
              <input
                className="input-field"
                type="password"
                placeholder="Enter new password"
                required
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
                style={{ height: 42, fontSize: 13, borderRadius: 10 }}
              />
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="btn-secondary" onClick={() => setAuthMode('login')} style={{ flex: 1 }}>
                Back to Login
              </button>
              <button type="submit" className="btn-primary" disabled={authLoading || !newPassword} style={{ flex: 2 }}>
                {authLoading ? 'Updating...' : 'Set New Password'}
              </button>
            </div>
          </form>
        )}

        {/* Citizen Grievance Portal Link */}
        <div style={{ marginTop: 18, textAlign: 'center' }}>
          <button
            type="button"
            onClick={() => router.push('/citizen/login')}
            style={{
              width: '100%',
              padding: '10px 14px',
              borderRadius: 10,
              background: 'rgba(16,185,129,0.08)',
              border: '1px solid rgba(16,185,129,0.25)',
              color: '#34d399',
              fontSize: 12.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Public Citizen? Open Citizen Grievance Portal →
          </button>
        </div>

        {/* Security Compliance Footnote */}
        <div style={{
          marginTop: 24, paddingTop: 16,
          borderTop: '1px solid rgba(255,255,255,0.06)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
          color: '#64748b', fontSize: 11,
        }}>
          <Lock size={12} color="#10b981" />
          <span>256-Bit TLS Encryption · ISO/IEC 27001 & RBAC Compliant</span>
        </div>
      </div>
    </div>
  );
}
