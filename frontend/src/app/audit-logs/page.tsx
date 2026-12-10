'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import api, { getAuthToken } from '@/lib/api';
import {
  ScrollText,
  Search,
  Filter,
  Download,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Bot,
  Users,
  Activity,
  ChevronLeft,
  ChevronRight,
  Eye,
  X,
  Calendar,
  AlertCircle,
  Loader2,
} from 'lucide-react';

interface AuditLogEntry {
  id: string;
  user_id?: string | null;
  username?: string | null;
  user_full_name?: string | null;
  user_role?: string | null;
  action: string;
  resource_type: string;
  resource_id?: string | null;
  details: Record<string, any>;
  ip_address?: string | null;
  timestamp: string;
}

const ACTION_BADGE_MAP: Record<string, { color: string; bg: string; border: string }> = {
  ACCESS_DENIED: { color: '#fb7185', bg: 'rgba(244,63,94,0.14)', border: 'rgba(244,63,94,0.35)' },
  DELETE: { color: '#fb7185', bg: 'rgba(244,63,94,0.14)', border: 'rgba(244,63,94,0.35)' },
  ADMIN_DELETE_USER: { color: '#fb7185', bg: 'rgba(244,63,94,0.14)', border: 'rgba(244,63,94,0.35)' },
  LOGIN: { color: '#34d399', bg: 'rgba(16,185,129,0.14)', border: 'rgba(16,185,129,0.3)' },
  REGISTER: { color: '#34d399', bg: 'rgba(16,185,129,0.14)', border: 'rgba(16,185,129,0.3)' },
  UPLOAD: { color: '#38bdf8', bg: 'rgba(14,165,233,0.14)', border: 'rgba(14,165,233,0.3)' },
  CREATE: { color: '#38bdf8', bg: 'rgba(14,165,233,0.14)', border: 'rgba(14,165,233,0.3)' },
  CHAT: { color: '#f0d078', bg: 'rgba(212,168,67,0.14)', border: 'rgba(212,168,67,0.35)' },
  GLOBAL_CHAT: { color: '#f0d078', bg: 'rgba(212,168,67,0.14)', border: 'rgba(212,168,67,0.35)' },
  EVALUATE: { color: '#a5b4fc', bg: 'rgba(99,102,241,0.15)', border: 'rgba(99,102,241,0.35)' },
  SUMMARIZE: { color: '#a5b4fc', bg: 'rgba(99,102,241,0.15)', border: 'rgba(99,102,241,0.35)' },
  TRANSCRIBE: { color: '#a5b4fc', bg: 'rgba(99,102,241,0.15)', border: 'rgba(99,102,241,0.35)' },
  EXPORT: { color: '#2dd4bf', bg: 'rgba(20,184,166,0.14)', border: 'rgba(20,184,166,0.3)' },
};

const DEFAULT_BADGE = {
  color: '#cbd5e1',
  bg: 'rgba(148,163,184,0.12)',
  border: 'rgba(148,163,184,0.25)',
};

const PAGE_SIZE = 50;

export default function AuditLogsPage() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [usersList, setUsersList] = useState<any[]>([]);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState({
    total_events: 0,
    access_denied_count: 0,
    rag_query_count: 0,
    unique_users_count: 0,
  });
  const [availableActions, setAvailableActions] = useState<string[]>([]);
  const [availableResources, setAvailableResources] = useState<string[]>([]);

  // Filters & Pagination
  const [searchQuery, setSearchQuery] = useState('');
  const [userFilter, setUserFilter] = useState('all');
  const [actionFilter, setActionFilter] = useState('all');
  const [resourceFilter, setResourceFilter] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [offset, setOffset] = useState(0);

  // UI state
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<'csv' | 'json' | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [selectedLog, setSelectedLog] = useState<AuditLogEntry | null>(null);

  const loadAuditData = useCallback(async () => {
    const token = getAuthToken();
    if (!token) {
      router.replace('/login');
      return;
    }
    setLoading(true);
    setErrorMsg('');
    try {
      const profile = await api.getProfile();
      setCurrentUser(profile);

      if ((profile.role || '').toLowerCase() !== 'admin') {
        setLoading(false);
        return;
      }

      const [auditRes, usersRes] = await Promise.all([
        api.getAuditLogs({
          user_id: userFilter,
          action: actionFilter,
          resource_type: resourceFilter,
          start_date: startDate || undefined,
          end_date: endDate || undefined,
          search: searchQuery,
          limit: PAGE_SIZE,
          offset,
        }),
        usersList.length === 0 ? api.getUsers().catch(() => []) : Promise.resolve(usersList),
      ]);

      setLogs(auditRes?.logs || []);
      setTotal(auditRes?.total || 0);
      if (auditRes?.summary) setSummary(auditRes.summary);
      if (auditRes?.available_actions) setAvailableActions(auditRes.available_actions);
      if (auditRes?.available_resource_types) setAvailableResources(auditRes.available_resource_types);
      if (Array.isArray(usersRes) && usersRes.length > 0 && usersList.length === 0) {
        setUsersList(usersRes);
      }
    } catch (e: any) {
      if (e?.status === 401) {
        router.replace('/login');
        return;
      }
      setErrorMsg(e?.message || 'Failed to load audit trail');
    } finally {
      setLoading(false);
    }
  }, [router, userFilter, actionFilter, resourceFilter, startDate, endDate, searchQuery, offset, usersList.length]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadAuditData();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadAuditData]);

  const handleResetFilters = () => {
    setSearchQuery('');
    setUserFilter('all');
    setActionFilter('all');
    setResourceFilter('all');
    setStartDate('');
    setEndDate('');
    setOffset(0);
  };

  const handleExport = async (format: 'csv' | 'json') => {
    setExporting(format);
    try {
      const blob = await api.exportAuditLogs({
        format,
        user_id: userFilter,
        action: actionFilter,
        resource_type: resourceFilter,
        start_date: startDate || undefined,
        end_date: endDate || undefined,
        search: searchQuery,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      a.href = url;
      a.download = `civiclens_audit_trail_${stamp}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      loadAuditData();
    } catch (e: any) {
      setErrorMsg(e?.message || `Failed to export ${format.toUpperCase()} audit trail`);
    } finally {
      setExporting(null);
    }
  };

  const formatTimestamp = (iso: string) => {
    try {
      const d = new Date(iso.endsWith('Z') ? iso : `${iso}Z`);
      return d.toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  const formatDetailsPreview = (details: Record<string, any>) => {
    if (!details || Object.keys(details).length === 0) return '—';
    const entries = Object.entries(details)
      .slice(0, 3)
      .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
    return entries.join(' · ');
  };

  if (!loading && currentUser && (currentUser.role || '').toLowerCase() !== 'admin') {
    return (
      <div style={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#0a1628', padding: 24 }}>
        <div className="glass-card" style={{ maxWidth: 480, padding: 40, textAlign: 'center', borderRadius: 20 }}>
          <ShieldAlert size={54} color="#f43f5e" style={{ margin: '0 auto 16px' }} />
          <h1 style={{ fontSize: 22, fontWeight: 700, color: '#f1f5f9', marginBottom: 8 }}>Admin Access Required</h1>
          <p style={{ color: '#94a3b8', fontSize: 14, lineHeight: 1.6, marginBottom: 24 }}>
            Audit trails contain sensitive compliance and security telemetry accessible strictly to <strong>System Administrators</strong>.
          </p>
          <button className="btn-primary" onClick={() => router.push('/')}>
            Back to Dashboard
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ padding: '28px 32px', height: '100vh', overflowY: 'auto', background: 'linear-gradient(180deg, #070d18 0%, #0a1628 100%)' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 16, marginBottom: 24 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
            <div style={{ width: 38, height: 38, borderRadius: 10, background: 'rgba(212,168,67,0.14)', border: '1px solid rgba(212,168,67,0.25)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#f0d078' }}>
              <ScrollText size={20} />
            </div>
            <div>
              <h1 style={{ fontSize: 23, fontWeight: 700, color: '#f1f5f9', margin: 0 }}>
                Governance Audit Trails
              </h1>
              <p style={{ color: '#94a3b8', fontSize: 13, margin: '2px 0 0' }}>
                Immutable compliance log across authentication, document RBAC, RAG queries, evaluations, and exports.
              </p>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            className="btn-secondary"
            onClick={loadAuditData}
            disabled={loading}
            style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, padding: '9px 14px' }}
          >
            <RefreshCw size={15} /> Refresh
          </button>
          <button
            className="btn-secondary"
            onClick={() => handleExport('json')}
            disabled={exporting !== null || total === 0}
            style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, padding: '9px 14px' }}
          >
            <Download size={15} /> {exporting === 'json' ? 'Exporting...' : 'Export JSON'}
          </button>
          <button
            className="btn-primary"
            onClick={() => handleExport('csv')}
            disabled={exporting !== null || total === 0}
            style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, padding: '9px 16px' }}
          >
            <Download size={15} /> {exporting === 'csv' ? 'Exporting...' : 'Export CSV'}
          </button>
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14, marginBottom: 20 }}>
        <div className="glass-card" style={{ padding: '16px 18px', borderRadius: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>Matching Audit Events</span>
            <Activity size={16} color="#38bdf8" />
          </div>
          <div style={{ fontSize: 26, fontWeight: 800, color: '#f1f5f9' }}>{summary.total_events}</div>
          <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>Filtered activity records</div>
        </div>

        <div className="glass-card" style={{ padding: '16px 18px', borderRadius: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>RAG & AI Queries</span>
            <Bot size={16} color="#f0d078" />
          </div>
          <div style={{ fontSize: 26, fontWeight: 800, color: '#f0d078' }}>{summary.rag_query_count}</div>
          <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>Doc chat, global AI & evaluations</div>
        </div>

        <div className="glass-card" style={{ padding: '16px 18px', borderRadius: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>Blocked Access Attempts</span>
            <ShieldAlert size={16} color="#fb7185" />
          </div>
          <div style={{ fontSize: 26, fontWeight: 800, color: summary.access_denied_count > 0 ? '#fb7185' : '#34d399' }}>
            {summary.access_denied_count}
          </div>
          <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>RBAC / clearance denials</div>
        </div>

        <div className="glass-card" style={{ padding: '16px 18px', borderRadius: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>Active Actors</span>
            <Users size={16} color="#34d399" />
          </div>
          <div style={{ fontSize: 26, fontWeight: 800, color: '#f1f5f9' }}>{summary.unique_users_count}</div>
          <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>Distinct officers in view</div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="glass-card" style={{ padding: '16px 18px', borderRadius: 14, marginBottom: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: '#e2e8f0' }}>
            <Filter size={15} color="#f0d078" /> Filter Audit Logs
          </div>
          {(searchQuery || userFilter !== 'all' || actionFilter !== 'all' || resourceFilter !== 'all' || startDate || endDate) && (
            <button
              type="button"
              onClick={handleResetFilters}
              style={{ background: 'transparent', border: 'none', color: '#f0d078', fontSize: 12, cursor: 'pointer', padding: 0 }}
            >
              Reset all filters
            </button>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 1.6fr) repeat(3, minmax(140px, 1fr)) repeat(2, minmax(135px, 0.9fr))', gap: 10 }}>
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: '#64748b' }} />
            <input
              className="input-field"
              placeholder="Search user, document ID, question, IP..."
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setOffset(0); }}
              style={{ paddingLeft: 36, height: 38, fontSize: 12.5 }}
            />
          </div>

          <select
            className="input-field"
            value={userFilter}
            onChange={(e) => { setUserFilter(e.target.value); setOffset(0); }}
            style={{ height: 38, fontSize: 12.5 }}
          >
            <option value="all">All Users</option>
            {usersList.map((u) => (
              <option key={u.id} value={u.id}>
                {u.full_name} (@{u.username})
              </option>
            ))}
          </select>

          <select
            className="input-field"
            value={actionFilter}
            onChange={(e) => { setActionFilter(e.target.value); setOffset(0); }}
            style={{ height: 38, fontSize: 12.5 }}
          >
            <option value="all">All Actions</option>
            {availableActions.map((act) => (
              <option key={act} value={act}>{act}</option>
            ))}
          </select>

          <select
            className="input-field"
            value={resourceFilter}
            onChange={(e) => { setResourceFilter(e.target.value); setOffset(0); }}
            style={{ height: 38, fontSize: 12.5 }}
          >
            <option value="all">All Resources</option>
            {availableResources.map((res) => (
              <option key={res} value={res}>{res}</option>
            ))}
          </select>

          <div style={{ position: 'relative' }} title="From Date">
            <Calendar size={13} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#64748b', pointerEvents: 'none' }} />
            <input
              type="date"
              className="input-field"
              value={startDate}
              onChange={(e) => { setStartDate(e.target.value); setOffset(0); }}
              style={{ height: 38, fontSize: 12, paddingLeft: 30 }}
            />
          </div>

          <div style={{ position: 'relative' }} title="To Date">
            <Calendar size={13} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#64748b', pointerEvents: 'none' }} />
            <input
              type="date"
              className="input-field"
              value={endDate}
              onChange={(e) => { setEndDate(e.target.value); setOffset(0); }}
              style={{ height: 38, fontSize: 12, paddingLeft: 30 }}
            />
          </div>
        </div>
      </div>

      {/* Error Alert */}
      {errorMsg && (
        <div style={{ padding: '12px 16px', borderRadius: 12, background: 'rgba(244,63,94,0.12)', border: '1px solid rgba(244,63,94,0.3)', color: '#fb7185', fontSize: 13, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
          <AlertCircle size={16} /> {errorMsg}
        </div>
      )}

      {/* Audit Table */}
      <div className="glass-card" style={{ borderRadius: 16, overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)', background: 'rgba(255,255,255,0.02)', color: '#94a3b8', fontSize: 11.5, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                <th style={{ padding: '12px 16px' }}>Timestamp</th>
                <th style={{ padding: '12px 16px' }}>User</th>
                <th style={{ padding: '12px 16px' }}>Action</th>
                <th style={{ padding: '12px 16px' }}>Resource</th>
                <th style={{ padding: '12px 16px' }}>IP</th>
                <th style={{ padding: '12px 16px' }}>Details</th>
                <th style={{ padding: '12px 16px', textAlign: 'right' }}>Inspect</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={7} style={{ padding: 48, textAlign: 'center', color: '#94a3b8' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                      <Loader2 size={18} className="animate-spin" /> Loading audit trail...
                    </div>
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: 48, textAlign: 'center', color: '#64748b' }}>
                    No audit records match the active filters.
                  </td>
                </tr>
              ) : (
                logs.map((entry) => {
                  const badge = ACTION_BADGE_MAP[entry.action] || DEFAULT_BADGE;
                  return (
                    <tr
                      key={entry.id}
                      style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', transition: 'background 0.15s' }}
                    >
                      <td style={{ padding: '12px 16px', color: '#cbd5e1', whiteSpace: 'nowrap', fontSize: 12 }}>
                        {formatTimestamp(entry.timestamp)}
                      </td>
                      <td style={{ padding: '12px 16px' }}>
                        <div style={{ fontWeight: 600, color: '#f1f5f9', fontSize: 12.5 }}>
                          {entry.user_full_name || entry.username || 'System'}
                        </div>
                        <div style={{ fontSize: 11, color: '#64748b' }}>
                          {entry.username ? `@${entry.username}` : entry.user_id?.slice(0, 8) || 'internal'}
                          {entry.user_role ? ` · ${entry.user_role}` : ''}
                        </div>
                      </td>
                      <td style={{ padding: '12px 16px' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '3px 9px',
                            borderRadius: 999,
                            fontSize: 11,
                            fontWeight: 700,
                            color: badge.color,
                            background: badge.bg,
                            border: `1px solid ${badge.border}`,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {entry.action}
                        </span>
                      </td>
                      <td style={{ padding: '12px 16px' }}>
                        <div style={{ fontSize: 12.5, color: '#e2e8f0', textTransform: 'capitalize' }}>
                          {entry.resource_type}
                        </div>
                        {entry.resource_id && (
                          <div style={{ fontSize: 11, color: '#64748b', fontFamily: 'monospace' }}>
                            {entry.resource_id.slice(0, 14)}...
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '12px 16px', color: '#94a3b8', fontSize: 12, fontFamily: 'monospace' }}>
                        {entry.ip_address || '—'}
                      </td>
                      <td style={{ padding: '12px 16px', color: '#94a3b8', fontSize: 12, maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {formatDetailsPreview(entry.details)}
                      </td>
                      <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                        <button
                          type="button"
                          onClick={() => setSelectedLog(entry)}
                          className="btn-secondary"
                          style={{ padding: '5px 10px', fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}
                        >
                          <Eye size={13} /> View
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div style={{ padding: '12px 18px', borderTop: '1px solid rgba(255,255,255,0.06)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5, color: '#94a3b8' }}>
          <span>
            {total === 0
              ? 'Showing 0 results'
              : `Showing ${offset + 1}–${Math.min(offset + logs.length, total)} of ${total} audit events`}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn-secondary"
              disabled={offset === 0 || loading}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              style={{ padding: '6px 12px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}
            >
              <ChevronLeft size={14} /> Previous
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={offset + PAGE_SIZE >= total || loading}
              onClick={() => setOffset(offset + PAGE_SIZE)}
              style={{ padding: '6px 12px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}
            >
              Next <ChevronRight size={14} />
            </button>
          </div>
        </div>
      </div>

      {/* Inspect Event Modal */}
      {selectedLog && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(2, 6, 23, 0.78)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 200,
            padding: 20,
          }}
          onClick={() => setSelectedLog(null)}
        >
          <div
            className="glass-card"
            style={{ width: 580, maxWidth: '100%', padding: 26, borderRadius: 18, border: '1px solid rgba(212,168,67,0.28)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <ShieldCheck size={20} color="#f0d078" />
                <h2 style={{ fontSize: 17, fontWeight: 700, color: '#f1f5f9', margin: 0 }}>
                  Audit Event Inspection
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, fontSize: 12.5, marginBottom: 16 }}>
              <div style={{ padding: 10, borderRadius: 10, background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ color: '#64748b', fontSize: 11, marginBottom: 2 }}>Action</div>
                <div style={{ color: '#f0d078', fontWeight: 700 }}>{selectedLog.action}</div>
              </div>
              <div style={{ padding: 10, borderRadius: 10, background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ color: '#64748b', fontSize: 11, marginBottom: 2 }}>Timestamp</div>
                <div style={{ color: '#f1f5f9' }}>{formatTimestamp(selectedLog.timestamp)}</div>
              </div>
              <div style={{ padding: 10, borderRadius: 10, background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ color: '#64748b', fontSize: 11, marginBottom: 2 }}>Actor</div>
                <div style={{ color: '#f1f5f9' }}>
                  {selectedLog.user_full_name || 'System'} ({selectedLog.username ? `@${selectedLog.username}` : 'N/A'})
                </div>
              </div>
              <div style={{ padding: 10, borderRadius: 10, background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ color: '#64748b', fontSize: 11, marginBottom: 2 }}>Client IP</div>
                <div style={{ color: '#f1f5f9', fontFamily: 'monospace' }}>{selectedLog.ip_address || 'Not recorded'}</div>
              </div>
              <div style={{ gridColumn: '1 / -1', padding: 10, borderRadius: 10, background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ color: '#64748b', fontSize: 11, marginBottom: 2 }}>Target Resource</div>
                <div style={{ color: '#e2e8f0', fontFamily: 'monospace', wordBreak: 'break-all' }}>
                  {selectedLog.resource_type} {selectedLog.resource_id ? `/ ${selectedLog.resource_id}` : ''}
                </div>
              </div>
            </div>

            <div>
              <div style={{ color: '#94a3b8', fontSize: 11.5, fontWeight: 600, marginBottom: 6 }}>
                Event Metadata Payload
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: 14,
                  borderRadius: 10,
                  background: 'rgba(2, 6, 23, 0.7)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  color: '#cbd5e1',
                  fontSize: 12,
                  maxHeight: 240,
                  overflowY: 'auto',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {JSON.stringify(selectedLog.details || {}, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
