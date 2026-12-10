'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import api, { getAuthToken } from '@/lib/api';
import {
  FileSpreadsheet,
  Download,
  FileText,
  BarChart3,
  MessageSquareWarning,
  Landmark,
  Plus,
  RefreshCw,
  Loader2,
  AlertCircle,
  CheckCircle2,
  X,
} from 'lucide-react';

type ReportType = 'documents' | 'analytics' | 'complaints' | 'schemes';
type ExportFormat = 'pdf' | 'docx' | 'xlsx';

export default function ReportsCenterPage() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [overview, setOverview] = useState<any>(null);
  const [complaints, setComplaints] = useState<any[]>([]);
  const [schemes, setSchemes] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [activeSection, setActiveSection] = useState<'complaints' | 'schemes'>('complaints');

  // Create & Triage modals
  const [showComplaintModal, setShowComplaintModal] = useState(false);
  const [showSchemeModal, setShowSchemeModal] = useState(false);
  const [triageComplaint, setTriageComplaint] = useState<any>(null);
  const [triageForm, setTriageForm] = useState({ status: 'in_progress', assigned_to: '', resolution_notes: '' });
  const [saving, setSaving] = useState(false);

  const [complaintForm, setComplaintForm] = useState({
    citizen_name: '',
    contact: '',
    ward_or_location: '',
    department: 'auto',
    category: 'auto',
    title: '',
    description: '',
    priority: 'auto',
    assigned_to: '',
  });

  const [schemeForm, setSchemeForm] = useState({
    name: '',
    department: 'Social Welfare',
    category: 'Welfare & Infrastructure',
    status: 'active',
    budget_allocated: '',
    budget_utilized: '',
    target_beneficiaries: '',
    beneficiaries_reached: '',
    completion_percent: '',
    description: '',
  });

  const isReadOnly = currentUser?.role?.toLowerCase() === 'leader';

  const loadData = useCallback(async () => {
    const token = getAuthToken();
    if (!token) {
      router.replace('/login');
      return;
    }
    setLoading(true);
    setErrorMsg('');
    try {
      const [profile, ov, compList, schList] = await Promise.all([
        api.getProfile(),
        api.getReportsOverview(),
        api.listComplaints().catch(() => []),
        api.listSchemes().catch(() => []),
      ]);
      setCurrentUser(profile);
      setOverview(ov);
      setComplaints(compList || []);
      setSchemes(schList || []);
    } catch (e: any) {
      if (e?.status === 401) {
        router.replace('/login');
        return;
      }
      setErrorMsg(e?.message || 'Failed to load reports data');
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleExportReport = async (type: ReportType, format: ExportFormat) => {
    const key = `${type}-${format}`;
    setExportingKey(key);
    setErrorMsg('');
    try {
      const blob = await api.exportGovernanceReport(type, format);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `civiclens_${type}_report_${stamp}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setErrorMsg(e?.message || `Failed to export ${type} report`);
    } finally {
      setExportingKey(null);
    }
  };

  const handleCreateComplaint = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.createComplaint(complaintForm);
      setShowComplaintModal(false);
      setComplaintForm({
        citizen_name: '',
        contact: '',
        ward_or_location: '',
        department: 'auto',
        category: 'auto',
        title: '',
        description: '',
        priority: 'auto',
        assigned_to: '',
      });
      await loadData();
    } catch (err: any) {
      alert(err.message || 'Failed to register complaint');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveTriage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!triageComplaint) return;
    setSaving(true);
    try {
      await api.updateComplaint(triageComplaint.id, triageForm);
      setTriageComplaint(null);
      await loadData();
    } catch (err: any) {
      alert(err.message || 'Failed to save resolution update');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateComplaintStatus = async (id: string, status: string) => {
    try {
      await api.updateComplaint(id, { status });
      await loadData();
    } catch (err: any) {
      alert(err.message || 'Failed to update complaint status');
    }
  };

  const handleCreateScheme = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.createScheme({
        ...schemeForm,
        budget_allocated: Number(schemeForm.budget_allocated || 0),
        budget_utilized: Number(schemeForm.budget_utilized || 0),
        target_beneficiaries: Number(schemeForm.target_beneficiaries || 0),
        beneficiaries_reached: Number(schemeForm.beneficiaries_reached || 0),
        completion_percent: Number(schemeForm.completion_percent || 0),
      });
      setShowSchemeModal(false);
      setSchemeForm({
        name: '',
        department: 'Social Welfare',
        category: 'Welfare & Infrastructure',
        status: 'active',
        budget_allocated: '',
        budget_utilized: '',
        target_beneficiaries: '',
        beneficiaries_reached: '',
        completion_percent: '',
        description: '',
      });
      await loadData();
    } catch (err: any) {
      alert(err.message || 'Failed to create scheme record');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateSchemeStatus = async (id: string, status: string) => {
    try {
      await api.updateScheme(id, { status });
      await loadData();
    } catch (err: any) {
      alert(err.message || 'Failed to update scheme status');
    }
  };

  const reportCards: {
    type: ReportType;
    title: string;
    subtitle: string;
    metric: string;
    icon: any;
    accent: string;
  }[] = [
    {
      type: 'analytics',
      title: 'Governance & Performance Analytics',
      subtitle: 'Meetings completion, action SLA tracking, document inventory, and RAG quality KPIs.',
      metric: overview
        ? `${overview.meetings?.total || 0} Meetings · ${overview.action_items?.total || 0} Actions`
        : 'Loading...',
      icon: BarChart3,
      accent: '#f0d078',
    },
    {
      type: 'documents',
      title: 'Document Summaries Portfolio',
      subtitle: 'RBAC-filtered executive summaries, AI classifications, keywords, and OCR indicators.',
      metric: overview ? `${overview.documents?.total_authorized || 0} Authorized Documents` : 'Loading...',
      icon: FileText,
      accent: '#38bdf8',
    },
    {
      type: 'complaints',
      title: 'Citizen Complaint Report',
      subtitle: 'Public grievance register, priority escalation status, ward mapping, and resolution notes.',
      metric: overview
        ? `${overview.complaints?.total || 0} Total · ${overview.complaints?.resolved || 0} Resolved`
        : 'Loading...',
      icon: MessageSquareWarning,
      accent: '#fb7185',
    },
    {
      type: 'schemes',
      title: 'Government Scheme Report',
      subtitle: 'Scheme budget utilization, beneficiary reach, completion %, and linked Scheme Documents.',
      metric: overview
        ? `${overview.schemes?.total || 0} Schemes · ${overview.schemes?.linked_scheme_documents || 0} Scheme Docs`
        : 'Loading...',
      icon: Landmark,
      accent: '#34d399',
    },
  ];

  return (
    <div style={{ padding: '28px 32px', height: '100vh', overflowY: 'auto', background: 'linear-gradient(180deg, #070d18 0%, #0a1628 100%)' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 16, marginBottom: 24 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 40, height: 40, borderRadius: 10, background: 'rgba(212,168,67,0.14)', border: '1px solid rgba(212,168,67,0.28)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#f0d078' }}>
            <FileSpreadsheet size={20} />
          </div>
          <div>
            <h1 style={{ fontSize: 23, fontWeight: 700, color: '#f1f5f9', margin: 0 }}>
              Governance Reports & Analytics Center
            </h1>
            <p style={{ color: '#94a3b8', fontSize: 13, margin: '2px 0 0' }}>
              Export official reports in PDF, Word (.docx), and Excel (.xlsx) across documents, analytics, complaints, and schemes.
            </p>
          </div>
        </div>

        <button
          onClick={loadData}
          disabled={loading}
          className="btn-secondary"
          style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13 }}
        >
          <RefreshCw size={14} /> Refresh Data
        </button>
      </div>

      {errorMsg && (
        <div style={{ padding: '12px 16px', borderRadius: 12, background: 'rgba(244,63,94,0.12)', border: '1px solid rgba(244,63,94,0.3)', color: '#fb7185', fontSize: 13, marginBottom: 18, display: 'flex', alignItems: 'center', gap: 8 }}>
          <AlertCircle size={16} /> {errorMsg}
        </div>
      )}

      {/* Multi-Format Report Generator Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16, marginBottom: 28 }}>
        {reportCards.map(card => {
          const Icon = card.icon;
          return (
            <div key={card.type} className="glass-card" style={{ padding: '20px 22px', borderRadius: 16, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 14 }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 10 }}>
                  <div style={{ width: 36, height: 36, borderRadius: 9, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: card.accent }}>
                    <Icon size={18} />
                  </div>
                  <span style={{ fontSize: 11, fontWeight: 600, color: card.accent, background: 'rgba(255,255,255,0.04)', padding: '3px 9px', borderRadius: 999, border: '1px solid rgba(255,255,255,0.08)' }}>
                    {card.metric}
                  </span>
                </div>
                <h2 style={{ fontSize: 15.5, fontWeight: 700, color: '#f1f5f9', margin: '0 0 6px' }}>{card.title}</h2>
                <p style={{ fontSize: 12.5, color: '#94a3b8', lineHeight: 1.5, margin: 0 }}>{card.subtitle}</p>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 10, borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                {(['pdf', 'docx', 'xlsx'] as ExportFormat[]).map(fmt => {
                  const busy = exportingKey === `${card.type}-${fmt}`;
                  return (
                    <button
                      key={fmt}
                      type="button"
                      disabled={exportingKey !== null}
                      onClick={() => handleExportReport(card.type, fmt)}
                      className={fmt === 'xlsx' ? 'btn-primary' : 'btn-secondary'}
                      style={{ flex: 1, minWidth: 82, padding: '7px 10px', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}
                    >
                      {busy ? <Loader2 size={13} style={{ animation: 'spin 1s linear infinite' }} /> : <Download size={13} />}
                      {fmt === 'pdf' ? 'PDF' : fmt === 'docx' ? 'Word' : 'Excel'}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Live Governance Trackers (Complaints & Schemes) */}
      <div className="glass-card" style={{ borderRadius: 16, overflow: 'hidden' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 20px', borderBottom: '1px solid rgba(255,255,255,0.08)', flexWrap: 'wrap', gap: 12 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={() => setActiveSection('complaints')}
              className={activeSection === 'complaints' ? 'btn-primary' : 'btn-secondary'}
              style={{ fontSize: 12.5, padding: '7px 14px', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <MessageSquareWarning size={14} /> Citizen Complaints ({complaints.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('schemes')}
              className={activeSection === 'schemes' ? 'btn-primary' : 'btn-secondary'}
              style={{ fontSize: 12.5, padding: '7px 14px', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <Landmark size={14} /> Government Schemes ({schemes.length})
            </button>
          </div>

          {!isReadOnly && (
            <button
              type="button"
              className="btn-primary"
              onClick={() => (activeSection === 'complaints' ? setShowComplaintModal(true) : setShowSchemeModal(true))}
              style={{ fontSize: 12.5, padding: '7px 14px', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <Plus size={14} />
              {activeSection === 'complaints' ? 'Register Complaint' : 'Add Government Scheme'}
            </button>
          )}
        </div>

        {/* Complaints Table */}
        {activeSection === 'complaints' && (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)', background: 'rgba(255,255,255,0.02)', color: '#94a3b8', fontSize: 11.5, textTransform: 'uppercase' }}>
                  <th style={{ padding: '12px 16px' }}>Tracking ID</th>
                  <th style={{ padding: '12px 16px' }}>Issue & Citizen</th>
                  <th style={{ padding: '12px 16px' }}>Department / Ward</th>
                  <th style={{ padding: '12px 16px' }}>Priority</th>
                  <th style={{ padding: '12px 16px' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={5} style={{ padding: 36, textAlign: 'center', color: '#94a3b8' }}>Loading complaints...</td>
                  </tr>
                ) : complaints.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ padding: 36, textAlign: 'center', color: '#64748b' }}>
                      No citizen complaints recorded yet. {!isReadOnly && 'Click "Register Complaint" above to add an entry.'}
                    </td>
                  </tr>
                ) : (
                  complaints.map(c => (
                    <tr key={c.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                      <td style={{ padding: '12px 16px', fontFamily: 'monospace', color: '#f0d078', fontWeight: 700 }}>{c.tracking_code}</td>
                      <td style={{ padding: '12px 16px' }}>
                        <div style={{ fontWeight: 600, color: '#f1f5f9' }}>{c.title}</div>
                        <div style={{ fontSize: 11.5, color: '#94a3b8' }}>
                          {c.citizen_name} · <span style={{ color: '#38bdf8' }}>{c.category || 'Public Service'}</span> {c.assigned_to ? `· Officer: ${c.assigned_to}` : ''}
                        </div>
                      </td>
                      <td style={{ padding: '12px 16px', color: '#cbd5e1', fontSize: 12.5 }}>
                        <div>{c.department}</div>
                        <div style={{ fontSize: 11, color: '#64748b' }}>{c.ward_or_location || '—'}</div>
                      </td>
                      <td style={{ padding: '12px 16px', textTransform: 'uppercase', fontSize: 11.5, fontWeight: 700, color: c.priority === 'critical' || c.priority === 'high' ? '#fb7185' : '#cbd5e1' }}>
                        {c.priority}
                      </td>
                      <td style={{ padding: '12px 16px' }}>
                        {!isReadOnly ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <select
                              className="input-field"
                              value={c.status}
                              onChange={e => handleUpdateComplaintStatus(c.id, e.target.value)}
                              style={{ fontSize: 12, padding: '4px 8px', width: 125 }}
                            >
                              <option value="pending">Pending</option>
                              <option value="in_progress">In Progress</option>
                              <option value="resolved">Resolved</option>
                              <option value="escalated">Escalated</option>
                            </select>
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => {
                                setTriageComplaint(c);
                                setTriageForm({
                                  status: c.status || 'in_progress',
                                  assigned_to: c.assigned_to || '',
                                  resolution_notes: c.resolution_notes || '',
                                });
                              }}
                              style={{ fontSize: 11.5, padding: '4px 9px' }}
                            >
                              Assign / Note
                            </button>
                          </div>
                        ) : (
                          <span style={{ textTransform: 'uppercase', fontSize: 11.5, fontWeight: 700, color: c.status === 'resolved' ? '#34d399' : '#f0d078' }}>
                            {c.status}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Schemes Table */}
        {activeSection === 'schemes' && (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)', background: 'rgba(255,255,255,0.02)', color: '#94a3b8', fontSize: 11.5, textTransform: 'uppercase' }}>
                  <th style={{ padding: '12px 16px' }}>Code</th>
                  <th style={{ padding: '12px 16px' }}>Scheme & Department</th>
                  <th style={{ padding: '12px 16px' }}>Budget (Utilized / Allocated)</th>
                  <th style={{ padding: '12px 16px' }}>Beneficiaries</th>
                  <th style={{ padding: '12px 16px' }}>Progress / Status</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={5} style={{ padding: 36, textAlign: 'center', color: '#94a3b8' }}>Loading schemes...</td>
                  </tr>
                ) : schemes.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ padding: 36, textAlign: 'center', color: '#64748b' }}>
                      No structured scheme records added yet (uploaded &ldquo;Scheme Document&rdquo; files are still included automatically in Scheme exports).
                    </td>
                  </tr>
                ) : (
                  schemes.map(s => (
                    <tr key={s.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                      <td style={{ padding: '12px 16px', fontFamily: 'monospace', color: '#34d399', fontWeight: 700 }}>{s.scheme_code}</td>
                      <td style={{ padding: '12px 16px' }}>
                        <div style={{ fontWeight: 600, color: '#f1f5f9' }}>{s.name}</div>
                        <div style={{ fontSize: 11.5, color: '#94a3b8' }}>{s.department} · {s.category}</div>
                      </td>
                      <td style={{ padding: '12px 16px', color: '#cbd5e1', fontSize: 12.5 }}>
                        ₹{Number(s.budget_utilized || 0).toLocaleString()} / ₹{Number(s.budget_allocated || 0).toLocaleString()}
                      </td>
                      <td style={{ padding: '12px 16px', color: '#cbd5e1', fontSize: 12.5 }}>
                        {Number(s.beneficiaries_reached || 0).toLocaleString()} / {Number(s.target_beneficiaries || 0).toLocaleString()}
                      </td>
                      <td style={{ padding: '12px 16px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span style={{ fontWeight: 700, color: '#f0d078', fontSize: 12 }}>{Math.round(s.completion_percent || 0)}%</span>
                          {!isReadOnly ? (
                            <select
                              className="input-field"
                              value={s.status}
                              onChange={e => handleUpdateSchemeStatus(s.id, e.target.value)}
                              style={{ fontSize: 12, padding: '4px 8px', width: 120 }}
                            >
                              <option value="planned">Planned</option>
                              <option value="active">Active</option>
                              <option value="completed">Completed</option>
                              <option value="on_hold">On Hold</option>
                            </select>
                          ) : (
                            <span style={{ textTransform: 'uppercase', fontSize: 11.5, color: '#34d399' }}>{s.status}</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal: Register Complaint */}
      {showComplaintModal && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'rgba(2,6,23,0.75)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
          onClick={() => setShowComplaintModal(false)}
        >
          <div className="glass-card" style={{ width: 520, maxWidth: '100%', padding: 26, borderRadius: 18 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h2 style={{ fontSize: 17, fontWeight: 700, color: '#f0d078', margin: 0 }}>Register Citizen Complaint</h2>
              <button onClick={() => setShowComplaintModal(false)} style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <form onSubmit={handleCreateComplaint} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <input className="input-field" placeholder="Complaint Title *" required value={complaintForm.title} onChange={e => setComplaintForm({ ...complaintForm, title: e.target.value })} />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <input className="input-field" placeholder="Citizen Name *" required value={complaintForm.citizen_name} onChange={e => setComplaintForm({ ...complaintForm, citizen_name: e.target.value })} />
                <input className="input-field" placeholder="Ward / Location" value={complaintForm.ward_or_location} onChange={e => setComplaintForm({ ...complaintForm, ward_or_location: e.target.value })} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <input className="input-field" placeholder="Department ('auto' for AI routing)" value={complaintForm.department} onChange={e => setComplaintForm({ ...complaintForm, department: e.target.value })} />
                <select className="input-field" value={complaintForm.priority} onChange={e => setComplaintForm({ ...complaintForm, priority: e.target.value })}>
                  <option value="auto">Auto-Detect Priority (AI)</option>
                  <option value="low">Low Priority</option>
                  <option value="medium">Medium Priority</option>
                  <option value="high">High Priority</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
              <input className="input-field" placeholder="Assigned Officer (optional)" value={complaintForm.assigned_to} onChange={e => setComplaintForm({ ...complaintForm, assigned_to: e.target.value })} />
              <textarea className="input-field" placeholder="Complaint Description" rows={3} value={complaintForm.description} onChange={e => setComplaintForm({ ...complaintForm, description: e.target.value })} />
              <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
                <button type="button" className="btn-secondary" onClick={() => setShowComplaintModal(false)} style={{ flex: 1 }}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={saving} style={{ flex: 2 }}>
                  {saving ? 'Saving...' : 'Save Complaint'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Assign Officer & Resolution Note */}
      {triageComplaint && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'rgba(2,6,23,0.75)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
          onClick={() => setTriageComplaint(null)}
        >
          <div className="glass-card" style={{ width: 500, maxWidth: '100%', padding: 26, borderRadius: 18 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h2 style={{ fontSize: 17, fontWeight: 700, color: '#f0d078', margin: 0 }}>
                Update Grievance ({triageComplaint.tracking_code})
              </h2>
              <button onClick={() => setTriageComplaint(null)} style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <form onSubmit={handleSaveTriage} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <select className="input-field" value={triageForm.status} onChange={e => setTriageForm({ ...triageForm, status: e.target.value })}>
                <option value="pending">Pending</option>
                <option value="in_progress">In Progress</option>
                <option value="resolved">Resolved</option>
                <option value="escalated">Escalated</option>
              </select>
              <input className="input-field" placeholder="Assign Officer Name / Designation" value={triageForm.assigned_to} onChange={e => setTriageForm({ ...triageForm, assigned_to: e.target.value })} />
              <textarea className="input-field" placeholder="Official Resolution Notes (visible to citizen on tracking)" rows={3} value={triageForm.resolution_notes} onChange={e => setTriageForm({ ...triageForm, resolution_notes: e.target.value })} />
              <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
                <button type="button" className="btn-secondary" onClick={() => setTriageComplaint(null)} style={{ flex: 1 }}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={saving} style={{ flex: 2 }}>
                  {saving ? 'Updating...' : 'Save Update'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Add Scheme */}
      {showSchemeModal && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'rgba(2,6,23,0.75)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
          onClick={() => setShowSchemeModal(false)}
        >
          <div className="glass-card" style={{ width: 540, maxWidth: '100%', padding: 26, borderRadius: 18 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h2 style={{ fontSize: 17, fontWeight: 700, color: '#34d399', margin: 0 }}>Add Government Scheme</h2>
              <button onClick={() => setShowSchemeModal(false)} style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <form onSubmit={handleCreateScheme} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <input className="input-field" placeholder="Scheme Name *" required value={schemeForm.name} onChange={e => setSchemeForm({ ...schemeForm, name: e.target.value })} />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <input className="input-field" placeholder="Department" value={schemeForm.department} onChange={e => setSchemeForm({ ...schemeForm, department: e.target.value })} />
                <select className="input-field" value={schemeForm.status} onChange={e => setSchemeForm({ ...schemeForm, status: e.target.value })}>
                  <option value="active">Active</option>
                  <option value="planned">Planned</option>
                  <option value="completed">Completed</option>
                  <option value="on_hold">On Hold</option>
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <input className="input-field" type="number" min="0" step="any" placeholder="Budget Allocated (₹)" value={schemeForm.budget_allocated} onChange={e => setSchemeForm({ ...schemeForm, budget_allocated: e.target.value })} />
                <input className="input-field" type="number" min="0" step="any" placeholder="Budget Utilized (₹)" value={schemeForm.budget_utilized} onChange={e => setSchemeForm({ ...schemeForm, budget_utilized: e.target.value })} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                <input className="input-field" type="number" min="0" placeholder="Target Beneficiaries" value={schemeForm.target_beneficiaries} onChange={e => setSchemeForm({ ...schemeForm, target_beneficiaries: e.target.value })} />
                <input className="input-field" type="number" min="0" placeholder="Reached" value={schemeForm.beneficiaries_reached} onChange={e => setSchemeForm({ ...schemeForm, beneficiaries_reached: e.target.value })} />
                <input className="input-field" type="number" min="0" max="100" step="any" placeholder="Completion %" value={schemeForm.completion_percent} onChange={e => setSchemeForm({ ...schemeForm, completion_percent: e.target.value })} />
              </div>
              <textarea className="input-field" placeholder="Scheme Summary / Objectives" rows={3} value={schemeForm.description} onChange={e => setSchemeForm({ ...schemeForm, description: e.target.value })} />
              <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
                <button type="button" className="btn-secondary" onClick={() => setShowSchemeModal(false)} style={{ flex: 1 }}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={saving} style={{ flex: 2 }}>
                  {saving ? 'Saving...' : 'Save Scheme'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
