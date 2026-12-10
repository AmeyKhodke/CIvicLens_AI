'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import api, { clearAuthToken, getAuthToken, getTokenRole } from '@/lib/api';
import {
  MessageSquareWarning,
  Plus,
  Search,
  Sparkles,
  CheckCircle2,
  Clock,
  AlertTriangle,
  RefreshCw,
  LogOut,
  X,
  ShieldCheck,
  Loader2,
} from 'lucide-react';

const STATUS_BADGE: Record<string, { label: string; color: string; bg: string; border: string }> = {
  pending: { label: 'Pending Review', color: '#f59e0b', bg: 'rgba(245,158,11,0.14)', border: 'rgba(245,158,11,0.3)' },
  in_progress: { label: 'In Progress', color: '#38bdf8', bg: 'rgba(56,189,248,0.14)', border: 'rgba(56,189,248,0.3)' },
  resolved: { label: 'Resolved', color: '#34d399', bg: 'rgba(16,185,129,0.14)', border: 'rgba(16,185,129,0.3)' },
  escalated: { label: 'Escalated', color: '#fb7185', bg: 'rgba(244,63,94,0.14)', border: 'rgba(244,63,94,0.3)' },
};

export default function CitizenPortalPage() {
  const router = useRouter();
  const [user, setUser] = useState<any>(null);
  const [complaints, setComplaints] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);

  // New Grievance Form Modal
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    title: '',
    ward_or_location: '',
    contact: '',
    description: '',
  });
  const [recentCreated, setRecentCreated] = useState<any>(null);

  // Tracking Code Lookup
  const [trackCode, setTrackCode] = useState('');
  const [trackedResult, setTrackedResult] = useState<any>(null);
  const [trackError, setTrackError] = useState('');
  const [trackingLoading, setTrackingLoading] = useState(false);

  const loadData = useCallback(async () => {
    const token = getAuthToken();
    if (!token) {
      router.replace('/citizen/login');
      return;
    }
    if (getTokenRole() !== 'citizen') {
      router.replace('/');
      return;
    }
    setLoading(true);
    try {
      const [profile, myList] = await Promise.all([
        api.getProfile(),
        api.listMyComplaints(statusFilter),
      ]);
      setUser(profile);
      setComplaints(myList || []);
    } catch (e: any) {
      if (e?.status === 401) {
        clearAuthToken();
        router.replace('/citizen/login');
        return;
      }
    } finally {
      setLoading(false);
    }
  }, [router, statusFilter]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSubmitGrievance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) return;
    setSubmitting(true);
    try {
      const created = await api.submitCitizenComplaint({
        title: form.title,
        description: form.description,
        ward_or_location: form.ward_or_location || user?.department || '',
        contact: form.contact || user?.contact || '',
        citizen_name: user?.full_name || user?.username || '',
      });
      setRecentCreated(created);
      setShowSubmitModal(false);
      setForm({ title: '', ward_or_location: '', contact: '', description: '' });
      await loadData();
    } catch (err: any) {
      alert(err.message || 'Failed to submit complaint');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTrackLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trackCode.trim()) return;
    setTrackingLoading(true);
    setTrackError('');
    setTrackedResult(null);
    try {
      const res = await api.trackCitizenComplaint(trackCode);
      setTrackedResult(res);
    } catch (err: any) {
      setTrackError(err.message || 'Complaint tracking ID not found');
    } finally {
      setTrackingLoading(false);
    }
  };

  const handleLogout = async () => {
    await api.logout();
    router.replace('/citizen/login');
  };

  const pendingCount = complaints.filter(c => c.status === 'pending').length;
  const progressCount = complaints.filter(c => c.status === 'in_progress').length;
  const resolvedCount = complaints.filter(c => c.status === 'resolved').length;

  return (
    <div style={{ padding: '28px 32px', height: '100vh', overflowY: 'auto', background: 'linear-gradient(180deg, #070d18 0%, #0a1628 100%)' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 16, marginBottom: 24 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
            <h1 style={{ fontSize: 24, fontWeight: 800, color: '#f1f5f9', margin: 0 }}>
              Citizen Grievance Portal
            </h1>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 999, fontSize: 11, fontWeight: 700, background: 'rgba(16,185,129,0.14)', color: '#34d399', border: '1px solid rgba(16,185,129,0.3)' }}>
              <ShieldCheck size={12} /> Isolated Citizen View
            </span>
          </div>
          <p style={{ color: '#94a3b8', fontSize: 13, margin: 0 }}>
            Welcome, <strong style={{ color: '#e2e8f0' }}>{user?.full_name || user?.username}</strong> — file civic issues and track resolution progress privately.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 10 }}>
          <button
            type="button"
            onClick={() => setShowSubmitModal(true)}
            className="btn-primary"
            style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}
          >
            <Plus size={15} /> File New Complaint
          </button>
          <button type="button" onClick={loadData} className="btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            <RefreshCw size={14} /> Refresh
          </button>
          <button type="button" onClick={handleLogout} className="btn-icon" title="Sign Out">
            <LogOut size={16} />
          </button>
        </div>
      </div>

      {/* Confirmation Banner after Submission */}
      {recentCreated && (
        <div style={{ padding: '14px 18px', borderRadius: 14, background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.3)', marginBottom: 20, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <div style={{ fontSize: 13, color: '#d1fae5' }}>
            <strong style={{ color: '#34d399' }}>Complaint Registered!</strong> Tracking ID: <strong style={{ fontFamily: 'monospace', color: '#f0d078' }}>{recentCreated.tracking_code}</strong> · AI Routed Category: <strong>{recentCreated.category}</strong> → <strong>{recentCreated.department}</strong> ({recentCreated.priority?.toUpperCase()} priority)
          </div>
          <button onClick={() => setRecentCreated(null)} style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer' }}><X size={16} /></button>
        </div>
      )}

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 14, marginBottom: 22 }}>
        {[
          { label: 'My Total Complaints', val: complaints.length, color: '#f0d078', icon: MessageSquareWarning },
          { label: 'Pending Review', val: pendingCount, color: '#f59e0b', icon: Clock },
          { label: 'In Progress', val: progressCount, color: '#38bdf8', icon: Loader2 },
          { label: 'Resolved', val: resolvedCount, color: '#34d399', icon: CheckCircle2 },
        ].map((k, idx) => (
          <div key={idx} className="glass-card" style={{ padding: '16px 18px', borderRadius: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>{k.label}</span>
              <k.icon size={16} color={k.color} />
            </div>
            <div style={{ fontSize: 26, fontWeight: 800, color: '#f1f5f9' }}>{k.val}</div>
          </div>
        ))}
      </div>

      {/* Track by Tracking Code */}
      <div className="glass-card" style={{ padding: '16px 20px', borderRadius: 14, marginBottom: 22 }}>
        <form onSubmit={handleTrackLookup} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: 1, minWidth: 220 }}>
            <Search size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: '#64748b' }} />
            <input
              className="input-field"
              placeholder="Track your complaint by Tracking ID (e.g. CMP-2612-A1B2C)..."
              value={trackCode}
              onChange={e => setTrackCode(e.target.value)}
              style={{ paddingLeft: 36, height: 40, fontSize: 13 }}
            />
          </div>
          <button type="submit" className="btn-secondary" disabled={trackingLoading} style={{ height: 40, padding: '0 18px', fontSize: 13 }}>
            {trackingLoading ? 'Checking...' : 'Check Status'}
          </button>
        </form>
        {trackError && <div style={{ fontSize: 12.5, color: '#fb7185', marginTop: 10 }}>{trackError}</div>}
        {trackedResult && (
          <div style={{ marginTop: 12, padding: '12px 14px', borderRadius: 10, background: 'rgba(56,189,248,0.08)', border: '1px solid rgba(56,189,248,0.25)', fontSize: 13, color: '#e2e8f0' }}>
            <strong style={{ color: '#f0d078', fontFamily: 'monospace' }}>{trackedResult.tracking_code}</strong> — <strong>{trackedResult.title}</strong> · Status: <strong style={{ color: '#38bdf8', textTransform: 'uppercase' }}>{trackedResult.status}</strong> · Dept: {trackedResult.department}
            {trackedResult.resolution_notes && <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>Officer Note: {trackedResult.resolution_notes}</div>}
          </div>
        )}
      </div>

      {/* My Complaints List */}
      <div className="glass-card" style={{ borderRadius: 16, overflow: 'hidden' }}>
        <div style={{ padding: '14px 20px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: '#f1f5f9', margin: 0 }}>My Submitted Grievances</h2>
          <select
            className="input-field"
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value)}
            style={{ width: 160, height: 34, fontSize: 12.5 }}
          >
            <option value="all">All Statuses</option>
            <option value="pending">Pending</option>
            <option value="in_progress">In Progress</option>
            <option value="resolved">Resolved</option>
            <option value="escalated">Escalated</option>
          </select>
        </div>

        <div style={{ padding: 18 }}>
          {loading ? (
            <p style={{ color: '#94a3b8', textAlign: 'center', padding: 28 }}>Loading your complaints...</p>
          ) : complaints.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 36, color: '#64748b' }}>
              <AlertTriangle size={34} style={{ margin: '0 auto 10px', opacity: 0.4 }} />
              <p style={{ margin: '0 0 12px' }}>You have not submitted any civic complaints yet.</p>
              <button className="btn-primary" onClick={() => setShowSubmitModal(true)}>Submit Your First Complaint</button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {complaints.map(c => {
                const badge = STATUS_BADGE[c.status] || STATUS_BADGE.pending;
                return (
                  <div key={c.id} style={{ padding: '16px 18px', borderRadius: 12, background: 'rgba(255,255,255,0.025)', border: '1px solid rgba(255,255,255,0.07)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 6 }}>
                      <div>
                        <span style={{ fontFamily: 'monospace', color: '#f0d078', fontWeight: 700, fontSize: 12.5, marginRight: 10 }}>{c.tracking_code}</span>
                        <span style={{ fontSize: 15, fontWeight: 700, color: '#f1f5f9' }}>{c.title}</span>
                      </div>
                      <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 999, color: badge.color, background: badge.bg, border: `1px solid ${badge.border}` }}>
                        {badge.label}
                      </span>
                    </div>
                    {c.description && <p style={{ fontSize: 13, color: '#cbd5e1', margin: '4px 0 8px', lineHeight: 1.5 }}>{c.description}</p>}
                    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 11.5, color: '#94a3b8' }}>
                      <span style={{ color: '#34d399', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Sparkles size={11} /> AI Category: {c.category}
                      </span>
                      <span>Dept: {c.department}</span>
                      <span>Priority: {String(c.priority || 'medium').toUpperCase()}</span>
                      {c.ward_or_location && <span>Ward: {c.ward_or_location}</span>}
                      {c.assigned_to && <span>Officer: {c.assigned_to}</span>}
                    </div>
                    {c.resolution_notes && (
                      <div style={{ marginTop: 10, padding: '8px 12px', borderRadius: 8, background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.2)', fontSize: 12, color: '#a7f3d0' }}>
                        <strong>Resolution Update:</strong> {c.resolution_notes}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Modal: File New Complaint */}
      {showSubmitModal && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'rgba(2,6,23,0.78)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
          onClick={() => setShowSubmitModal(false)}
        >
          <div className="glass-card" style={{ width: 520, maxWidth: '100%', padding: 26, borderRadius: 18 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h2 style={{ fontSize: 17, fontWeight: 700, color: '#34d399', margin: 0 }}>Submit Civic Complaint</h2>
              <button onClick={() => setShowSubmitModal(false)} style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <div style={{ marginBottom: 14, padding: '8px 12px', borderRadius: 10, background: 'rgba(212,168,67,0.08)', border: '1px solid rgba(212,168,67,0.22)', fontSize: 12, color: '#f0d078', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Sparkles size={13} /> AI will automatically categorize your issue, assess priority, and route it to the matching department.
            </div>
            <form onSubmit={handleSubmitGrievance} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <input className="input-field" placeholder="Issue Title (e.g. Broken drinking water pipe near Main Market) *" required value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <input className="input-field" placeholder="Ward / Locality" value={form.ward_or_location} onChange={e => setForm({ ...form, ward_or_location: e.target.value })} />
                <input className="input-field" placeholder="Phone / Contact" value={form.contact} onChange={e => setForm({ ...form, contact: e.target.value })} />
              </div>
              <textarea className="input-field" placeholder="Describe the issue, duration, and exact landmark..." rows={4} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
              <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
                <button type="button" className="btn-secondary" onClick={() => setShowSubmitModal(false)} style={{ flex: 1 }}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={submitting} style={{ flex: 2 }}>
                  {submitting ? 'Categorizing & Submitting...' : 'Submit Grievance'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
