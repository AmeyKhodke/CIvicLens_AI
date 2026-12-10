'use client';
import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import api, { clearAuthToken, getAuthToken } from '@/lib/api';
import { 
  FileText, 
  Video, 
  CheckCircle2, 
  Clock, 
  Plus, 
  Search, 
  LogOut, 
  TrendingUp, 
  FileUp,
  MessageSquare,
  ShieldCheck,
  Crown,
  Building2,
  Users,
  ListTodo,
  MessageSquareWarning,
  Landmark,
  ScrollText,
  ArrowUpRight,
  FileSpreadsheet
} from 'lucide-react';
import ActivityChart from '@/components/ActivityChart';

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<any>(null);
  const [meetings, setMeetings] = useState<any[]>([]);
  const [documents, setDocuments] = useState<any[]>([]);
  const [pendingActions, setPendingActions] = useState<any[]>([]);
  const [complaints, setComplaints] = useState<any[]>([]);
  const [schemes, setSchemes] = useState<any[]>([]);
  const [updatingActionId, setUpdatingActionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  
  // PDF Upload State
  const [uploadingDoc, setUploadingDoc] = useState(false);

  useEffect(() => {
    const token = getAuthToken();
    if (!token) {
      router.replace('/login');
      return;
    }
    loadData();
  }, [searchQuery, router]);

  const loadData = async () => {
    try {
      const profile = await api.getProfile();
      setUser(profile);
      
      const [meetingsList, documentsList, actionsList, complaintsList, schemesList] = await Promise.all([
        api.getMeetings({ search: searchQuery }).catch(e => { if (e?.status !== 401) console.error(e); return []; }),
        api.getDocuments().catch(e => { if (e?.status !== 401) console.error(e); return []; }),
        api.getActionsDashboard().catch(() => []),
        api.listComplaints().catch(() => []),
        api.listSchemes().catch(() => []),
      ]);
      
      setMeetings(meetingsList || []);
      setDocuments(documentsList || []);
      setPendingActions(actionsList || []);
      setComplaints(complaintsList || []);
      setSchemes(schemesList || []);
    } catch (e: any) {
      const isAuthError = 
        e.status === 401 || 
        e.message?.toLowerCase().includes('token') || 
        e.message?.includes('401') || 
        e.message?.toLowerCase().includes('unauthorized') || 
        e.message?.includes('403');

      if (isAuthError) {
        clearAuthToken();
        router.replace('/login');
        return;
      } else {
        console.error('Data load failed:', e);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    await api.logout();
    setUser(null);
    setMeetings([]);
    setDocuments([]);
    setPendingActions([]);
    setComplaints([]);
    setSchemes([]);
    router.replace('/login');
  };

  const handleMarkActionComplete = async (actionId: string) => {
    setUpdatingActionId(actionId);
    try {
      await api.updateAction(actionId, { status: 'completed' });
      setPendingActions(prev => prev.filter(a => a.id !== actionId));
    } catch (err: any) {
      alert(err.message || 'Failed to update action status');
    } finally {
      setUpdatingActionId(null);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    
    setUploadingDoc(true);
    try {
      const res = await api.uploadDocument(file);
      router.push(`/documents/${res.id}`);
    } catch (err: any) {
      alert(err.message);
    } finally {
      setUploadingDoc(false);
    }
  };

  const isLeader = user?.role?.toLowerCase() === 'leader';
  const isAdmin = user?.role?.toLowerCase() === 'admin';

  const openComplaintsCount = complaints.filter(c => c.status !== 'resolved').length;
  const activeSchemesCount = schemes.filter(s => s.status === 'active').length;
  const policyCategories = new Set(['government policy', 'circular', 'notification', 'legal document', 'scheme document']);
  const policyDocs = documents.filter(d => policyCategories.has((d.category || '').toLowerCase()));
  const policyFeed = policyDocs.length > 0 ? policyDocs : documents;

  if (loading || !user) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#0a1628', color: '#94a3b8', fontSize: 14 }}>
        Verifying session...
      </div>
    );
  }

  // ── Authenticated Main Dashboard ──
  return (
    <div style={{ padding: '32px', height: '100vh', overflowY: 'auto' }}>
      
      {/* Welcome Header & Clearance Badge */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 28 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4 }}>
            <h1 style={{ fontSize: 26, fontWeight: 800, color: '#f1f5f9', margin: 0 }}>
              Welcome back, {user?.full_name?.split(' ')[0] || user?.username}
            </h1>
            <span style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              padding: '4px 12px', borderRadius: 20, fontSize: 11.5, fontWeight: 700,
              background: isLeader ? 'rgba(16,185,129,0.15)' : isAdmin ? 'rgba(245,158,11,0.15)' : 'rgba(99,102,241,0.15)',
              color: isLeader ? '#10b981' : isAdmin ? '#f59e0b' : '#818cf8',
              border: `1px solid ${isLeader ? 'rgba(16,185,129,0.3)' : isAdmin ? 'rgba(245,158,11,0.3)' : 'rgba(99,102,241,0.3)'}`
            }}>
              {isLeader && <ShieldCheck size={13} />}
              {isAdmin && <Crown size={13} />}
              {!isLeader && !isAdmin && <Building2 size={13} />}
              {isLeader ? 'Public Leader (Read-Only)' : isAdmin ? 'System Administrator' : user?.designation || 'Governance Officer'}
            </span>
          </div>
          <p style={{ color: '#94a3b8', fontSize: 13.5, margin: 0 }}>
            {isLeader 
              ? 'Read-only intelligence dashboard: Review executive summaries, decisions, and ask AI.' 
              : 'Governance analytics, consultations, and document intelligence co-pilot.'}
          </p>
        </div>

        <div style={{ display: 'flex', gap: 10 }}>
          <button
            onClick={() => router.push('/reports')}
            className="btn-secondary"
            style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}
          >
            <FileSpreadsheet size={15} /> Reports Center
          </button>
          {isAdmin && (
            <button 
              onClick={() => router.push('/users')} 
              className="btn-secondary" 
              style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}
            >
              <Users size={15} /> Manage Users
            </button>
          )}
          <button onClick={handleLogout} className="btn-icon" title="Logout">
            <LogOut size={18} />
          </button>
        </div>
      </div>

      {/* Main Unified KPI Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 16, marginBottom: 28 }}>
        {[
          { label: 'Total Meetings', value: meetings.length, icon: Video, color: '#8b5cf6', trend: 'Official sessions', href: '/meetings' },
          { label: 'Docs & Policies', value: documents.length, icon: FileText, color: '#10b981', trend: `${policyDocs.length} policy/scheme`, href: '/documents' },
          { label: 'Pending Action Items', value: pendingActions.length, icon: ListTodo, color: '#f59e0b', trend: 'Cross-meeting tasks', href: '/meetings' },
          { label: 'Citizen Complaints', value: complaints.length, icon: MessageSquareWarning, color: '#fb7185', trend: `${openComplaintsCount} open`, href: '/reports' },
          { label: 'Active Schemes', value: activeSchemesCount, icon: Landmark, color: '#38bdf8', trend: `${schemes.length} total tracked`, href: '/reports' },
        ].map((stat, i) => (
          <div
            key={i}
            className="glass-card active-hover"
            onClick={() => router.push(stat.href)}
            style={{ padding: 20, position: 'relative', overflow: 'hidden', cursor: 'pointer' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 }}>
              <div style={{ 
                width: 42, height: 42, borderRadius: 12, 
                background: stat.color + '15', display: 'flex', 
                alignItems: 'center', justifyContent: 'center', color: stat.color 
              }}>
                <stat.icon size={20} />
              </div>
              <span style={{ fontSize: 11, color: '#94a3b8', background: 'rgba(255,255,255,0.04)', padding: '3px 8px', borderRadius: 4 }}>
                {stat.trend}
              </span>
            </div>
            <h3 style={{ fontSize: 26, fontWeight: 800, marginBottom: 3, color: '#f1f5f9' }}>{stat.value}</h3>
            <p style={{ color: '#94a3b8', fontSize: 13, fontWeight: 500, margin: 0 }}>{stat.label}</p>
          </div>
        ))}
      </div>

      {/* Charts & Actions Row */}
      <div style={{ display: 'grid', gridTemplateColumns: isLeader ? '1fr' : '2fr 1fr', gap: 24, marginBottom: 32 }}>
        {/* Activity Chart */}
        <div className="glass-card" style={{ padding: 24 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
            <h2 style={{ fontSize: 17, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 10, margin: 0 }}>
              <TrendingUp size={18} color="#f0d078" /> Activity & Consultation Flow
            </h2>
            <div style={{ fontSize: 12, color: '#64748b', background: 'rgba(255,255,255,0.05)', padding: '4px 10px', borderRadius: 8 }}>
              Past 7 Days
            </div>
          </div>
          <div style={{ height: 230, width: '100%' }}>
            <ActivityChart />
          </div>
        </div>

        {/* Quick Actions (Hidden for Public Leader - Read Only role) */}
        {!isLeader && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Quick PDF Upload */}
            <div className="glass-card" style={{ 
              padding: 22, flex: 1, border: '1px dashed rgba(212, 168, 67, 0.25)', 
              display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
              textAlign: 'center'
            }}>
              <div style={{ 
                width: 48, height: 48, borderRadius: '50%', background: 'rgba(212, 168, 67, 0.1)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#f0d078',
                marginBottom: 12
              }}>
                <FileUp size={24} />
              </div>
              <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 4, margin: '0 0 4px' }}>Quick PDF Upload</h3>
              <p style={{ color: '#64748b', fontSize: 12, marginBottom: 14 }}>
                Process reports, audit memos, or official records.
              </p>
              <label className="btn-primary" style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, padding: '8px 16px' }}>
                {uploadingDoc ? 'Uploading...' : 'Choose Document'}
                <input type="file" hidden accept=".pdf,.docx,.txt" onChange={handleFileUpload} disabled={uploadingDoc} />
              </label>
            </div>

            {/* New Meeting Shortcut */}
            <button 
              className="glass-card" 
              onClick={() => router.push('/meetings')}
              style={{ 
                padding: 18, width: '100%', cursor: 'pointer', textAlign: 'left',
                display: 'flex', alignItems: 'center', gap: 14, border: '1px solid rgba(255,255,255,0.05)'
              }}
            >
              <div style={{ 
                width: 40, height: 40, borderRadius: 10, background: 'rgba(139, 92, 246, 0.15)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8b5cf6'
              }}>
                <Plus size={18} />
              </div>
              <div>
                <div style={{ fontSize: 14, fontWeight: 600, color: '#f1f5f9' }}>Create New Meeting</div>
                <div style={{ fontSize: 11.5, color: '#64748b' }}>Start a fresh audio/video transcription</div>
              </div>
            </button>
          </div>
        )}
      </div>

      {/* Unified Governance Intelligence Modules */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 20, marginBottom: 32 }}>

        {/* Pending Tasks / Action Items */}
        <div className="glass-card" style={{ padding: 22, borderRadius: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <h2 style={{ fontSize: 15.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8, margin: 0, color: '#f1f5f9' }}>
              <ListTodo size={17} color="#f59e0b" /> Pending Action Items ({pendingActions.length})
            </h2>
            <button onClick={() => router.push('/meetings')} style={{ background: 'transparent', border: 'none', color: '#f0d078', fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
              Meetings <ArrowUpRight size={13} />
            </button>
          </div>
          {pendingActions.length === 0 ? (
            <p style={{ fontSize: 12.5, color: '#64748b', margin: 0 }}>All meeting action items are completed.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {pendingActions.slice(0, 4).map(item => (
                <div key={item.id} style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.025)', border: '1px solid rgba(255,255,255,0.06)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div style={{ minWidth: 0, cursor: 'pointer' }} onClick={() => item.meeting_id && router.push(`/meetings/${item.meeting_id}`)}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.description}
                    </div>
                    <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                      {item.assigned_to || 'Unassigned'} · {item.deadline ? new Date(item.deadline).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : 'No deadline'} · {(item.priority || 'medium').toUpperCase()}
                    </div>
                  </div>
                  {!isLeader && (
                    <button
                      type="button"
                      disabled={updatingActionId === item.id}
                      onClick={() => handleMarkActionComplete(item.id)}
                      className="btn-secondary"
                      style={{ fontSize: 11, padding: '4px 9px', whiteSpace: 'nowrap' }}
                    >
                      {updatingActionId === item.id ? '...' : 'Done'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Citizen Complaints Watch */}
        <div className="glass-card" style={{ padding: 22, borderRadius: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <h2 style={{ fontSize: 15.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8, margin: 0, color: '#f1f5f9' }}>
              <MessageSquareWarning size={17} color="#fb7185" /> Citizen Complaints ({complaints.length})
            </h2>
            <button onClick={() => router.push('/reports')} style={{ background: 'transparent', border: 'none', color: '#f0d078', fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
              Manage & Export <ArrowUpRight size={13} />
            </button>
          </div>
          {complaints.length === 0 ? (
            <p style={{ fontSize: 12.5, color: '#64748b', margin: 0 }}>
              No citizen complaints logged yet. Open Reports Center to register or track public grievances.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {complaints.slice(0, 4).map(c => (
                <div key={c.id} onClick={() => router.push('/reports')} style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.025)', border: '1px solid rgba(255,255,255,0.06)', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      <span style={{ color: '#f0d078', fontFamily: 'monospace', marginRight: 6 }}>{c.tracking_code}</span>
                      {c.title}
                    </div>
                    <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                      {c.department} · {c.ward_or_location || c.citizen_name}
                    </div>
                  </div>
                  <span style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', padding: '2px 8px', borderRadius: 999, background: c.status === 'resolved' ? 'rgba(16,185,129,0.15)' : 'rgba(244,63,94,0.15)', color: c.status === 'resolved' ? '#34d399' : '#fb7185' }}>
                    {c.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Government Schemes Progress */}
        <div className="glass-card" style={{ padding: 22, borderRadius: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <h2 style={{ fontSize: 15.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8, margin: 0, color: '#f1f5f9' }}>
              <Landmark size={17} color="#38bdf8" /> Government Schemes ({schemes.length})
            </h2>
            <button onClick={() => router.push('/reports')} style={{ background: 'transparent', border: 'none', color: '#f0d078', fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
              Tracker & Export <ArrowUpRight size={13} />
            </button>
          </div>
          {schemes.length === 0 ? (
            <p style={{ fontSize: 12.5, color: '#64748b', margin: 0 }}>
              No government schemes tracked yet. Add scheme entries in Reports Center to monitor budget utilization and beneficiary reach.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {schemes.slice(0, 4).map(s => (
                <div key={s.id} onClick={() => router.push('/reports')} style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.025)', border: '1px solid rgba(255,255,255,0.06)', cursor: 'pointer' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0' }}>{s.name}</span>
                    <span style={{ fontSize: 11.5, fontWeight: 700, color: '#34d399' }}>{Math.round(s.completion_percent || 0)}%</span>
                  </div>
                  <div style={{ height: 4, borderRadius: 999, background: 'rgba(255,255,255,0.06)', overflow: 'hidden', marginBottom: 5 }}>
                    <div style={{ height: '100%', width: `${Math.min(100, Math.round(s.completion_percent || 0))}%`, background: '#38bdf8' }} />
                  </div>
                  <div style={{ fontSize: 11, color: '#94a3b8' }}>
                    {s.department} · ₹{Number(s.budget_utilized || 0).toLocaleString()} / ₹{Number(s.budget_allocated || 0).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Policy, Circular & Legal Updates */}
        <div className="glass-card" style={{ padding: 22, borderRadius: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <h2 style={{ fontSize: 15.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8, margin: 0, color: '#f1f5f9' }}>
              <ScrollText size={17} color="#10b981" /> Policy & Circular Updates
            </h2>
            <button onClick={() => router.push('/documents')} style={{ background: 'transparent', border: 'none', color: '#f0d078', fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
              All Docs <ArrowUpRight size={13} />
            </button>
          </div>
          {policyFeed.length === 0 ? (
            <p style={{ fontSize: 12.5, color: '#64748b', margin: 0 }}>No authorized policy or governance documents indexed yet.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {policyFeed.slice(0, 4).map(d => (
                <div key={d.id} onClick={() => router.push(`/documents/${d.id}`)} style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.025)', border: '1px solid rgba(255,255,255,0.06)', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {d.title || d.filename}
                    </div>
                    <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                      {d.category || 'Official Report'} · {(d.confidentiality || 'internal').toUpperCase()} · {d.page_count || 1} pgs
                    </div>
                  </div>
                  <span style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', color: '#34d399' }}>
                    {d.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Recent Activities List */}
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
          <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>Recent Activities & Consultations</h2>
          <div style={{ display: 'flex', gap: 12 }}>
            <div style={{ position: 'relative' }}>
              <Search size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: '#64748b' }} />
              <input 
                className="input-field" 
                placeholder="Search records..." 
                style={{ paddingLeft: 36, width: 220, height: 36, fontSize: 13, borderRadius: 8 }}
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />
            </div>
          </div>
        </div>

        {loading ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16 }}>
            {[1,2,3].map(i => <div key={i} className="skeleton" style={{ height: 140, borderRadius: 14 }} />)}
          </div>
        ) : meetings.length === 0 ? (
          <div className="glass-card" style={{ padding: 48, textAlign: 'center', color: '#64748b' }}>
             <p>No recent activities found.</p>
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 16 }}>
            {meetings.slice(0, 6).map((meeting) => (
              <div 
                key={meeting.id} 
                className="glass-card active-hover" 
                style={{ padding: 18, cursor: 'pointer', borderRadius: 14 }}
                onClick={() => router.push(`/meetings/${meeting.id}`)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
                  <span className={`badge badge-${meeting.status}`} style={{ fontSize: 10 }}>{meeting.status}</span>
                  <span style={{ fontSize: 11.5, color: '#64748b' }}>{new Date(meeting.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>
                </div>
                <h3 style={{ fontSize: 14.5, fontWeight: 600, marginBottom: 10, lineHeight: 1.4, color: '#f1f5f9' }}>{meeting.title}</h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: '#94a3b8' }}>
                    <Clock size={13} /> {meeting.duration_seconds ? `${Math.floor(meeting.duration_seconds/60)}m` : '--'}
                  </div>
                  {meeting.has_summary && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: '#10b981' }}>
                      <CheckCircle2 size={13} /> Summarized
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

    </div>
  );
}
