'use client';
import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { Bot, Send, Sparkles, Loader2, BrainCircuit, Trash2, Globe, ArrowUpRight, Compass } from 'lucide-react';
import api, { getAuthToken } from '@/lib/api';
import FormattedMessage from '@/components/FormattedMessage';

interface NavAction {
  label: string;
  route: string;
  description?: string;
}

interface Message {
  role: 'user' | 'assistant';
  content: string;
  sources?: any[];
  suggested_actions?: NavAction[];
  mode?: 'document' | 'general';
}

const ASSISTANT_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi (हिन्दी)' },
  { code: 'mr', label: 'Marathi (मराठी)' },
  { code: 'ta', label: 'Tamil (தமிழ்)' },
  { code: 'te', label: 'Telugu (తెలుగు)' },
  { code: 'bn', label: 'Bengali (বাংলা)' },
  { code: 'gu', label: 'Gujarati (ગુજરાતી)' },
  { code: 'kn', label: 'Kannada (ಕನ್ನಡ)' },
  { code: 'pa', label: 'Punjabi (ਪੰਜਾਬੀ)' },
  { code: 'ur', label: 'Urdu (اردو)' },
];

const SUGGESTION_PROMPTS = [
  "What pending action items and deadlines exist across recent meetings?",
  "Summarize active government schemes, budgets, and beneficiary progress.",
  "List open or high-priority citizen complaints by department.",
  "What policy updates and key findings exist in our governance documents?"
];

const generalAnswer = (question: string): { content: string; suggested_actions?: NavAction[] } | null => {
  const q = question.toLowerCase().trim();
  if (/^(hi|hello|hey|namaste)\b/.test(q) && q.split(' ').length <= 4) {
    return {
      content: "Hello! I'm CivicLens AI, your unified governance assistant. I can search documents, meetings, pending action items, citizen complaints, and government schemes — and help you navigate directly to any section.",
      suggested_actions: [
        { label: 'Governance Dashboard', route: '/', description: 'View KPIs & pending tasks' },
        { label: 'Documents', route: '/documents', description: 'Upload & inspect records' },
        { label: 'Reports Center', route: '/reports', description: 'Complaints, schemes & exports' },
      ],
    };
  }
  if (/how are you/.test(q)) {
    return { content: "I'm functioning well, thank you! Ready to query across your governance documents, meetings, complaints, and schemes." };
  }
  if (/who are you|what are you/.test(q)) {
    return { content: "I'm CivicLens AI — an intelligent governance co-pilot built to analyze documents, summarize meetings, track action items, monitor citizen complaints & schemes, and evaluate RAG quality." };
  }
  if (/^(where|how|open|go to|navigate|take me)\b/.test(q) && /upload|document|pdf|ragas|meeting|record|complaint|scheme|report|audit|user|dashboard/.test(q)) {
    const actions: NavAction[] = [];
    if (/document|upload|pdf|ragas/.test(q)) actions.push({ label: 'Open Document Intelligence', route: '/documents', description: 'Upload PDFs/DOCX, inspect summaries & RAGAS' });
    if (/meeting|record|transcript/.test(q)) actions.push({ label: 'Open Meetings Studio', route: '/meetings', description: 'Record live audio, transcribe & generate MoM' });
    if (/complaint|scheme|report|excel|export/.test(q)) actions.push({ label: 'Open Reports Center', route: '/reports', description: 'Manage complaints, schemes & download PDF/Word/Excel' });
    if (/audit/.test(q)) actions.push({ label: 'Open Audit Trails', route: '/audit-logs', description: 'Admin compliance & RBAC audit log viewer' });
    if (/user|rbac|role/.test(q)) actions.push({ label: 'Manage Users & RBAC', route: '/users', description: 'Admin role management' });
    if (/dashboard|home/.test(q)) actions.push({ label: 'Open Dashboard', route: '/', description: 'Unified governance overview' });
    return {
      content: "Here are direct navigation shortcuts for the CivicLens modules matching your request:",
      suggested_actions: actions,
    };
  }
  if (/what can you|help me/.test(q)) {
    return {
      content: "I can help you across the entire CivicLens platform:\n• **Documents & Policies**: Summarize files, filter by clearance, and answer grounded Q&A\n• **Meetings & Tasks**: Find decisions, speakers, and pending action items\n• **Citizen Complaints & Schemes**: Track open grievances, budgets, and progress\n• **Navigation & Multilingual Support**: Switch language above or ask where to find any feature",
      suggested_actions: [
        { label: 'Document Intelligence', route: '/documents' },
        { label: 'Meetings & MoM', route: '/meetings' },
        { label: 'Reports Center', route: '/reports' },
      ],
    };
  }
  if (/^(thanks|thank you)/.test(q)) {
    return { content: "You're welcome! Let me know if you want to explore another document, meeting, complaint, or scheme." };
  }
  return null;
};

export default function AssistantPage() {
  const router = useRouter();
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [language, setLanguage] = useState('en');
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Enforce login and load chat history on initial mount
  useEffect(() => {
    if (!getAuthToken()) {
      router.replace('/login');
      return;
    }
    try {
      const saved = localStorage.getItem('civiclens_orchestrator_chat');
      if (saved) {
        setMessages(JSON.parse(saved));
      }
    } catch (e) {
      console.error('Failed to load orchestrator chat history:', e);
    }
  }, [router]);

  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const updateMessagesAndStore = (newMsgs: Message[]) => {
    setMessages(newMsgs);
    try {
      localStorage.setItem('civiclens_orchestrator_chat', JSON.stringify(newMsgs));
    } catch (e) {
      console.error('Failed to save orchestrator chat to localStorage:', e);
    }
  };

  const handleClearChat = () => {
    if (messages.length === 0) return;
    if (confirm('Clear chat conversation history for the AI Assistant?')) {
      setMessages([]);
      localStorage.removeItem('civiclens_orchestrator_chat');
    }
  };

  const handleSend = async (question: string) => {
    const q = question || input;
    if (!q.trim() || loading) return;
    setInput('');

    const userMsg: Message = { role: 'user', content: q };
    const updatedWithUser = [...messages, userMsg];
    updateMessagesAndStore(updatedWithUser);
    setLoading(true);

    // Check for general conversational / direct navigation queries first
    const localReply = generalAnswer(q);
    if (localReply) {
      setTimeout(() => {
        const assistantMsg: Message = {
          role: 'assistant',
          content: localReply.content,
          suggested_actions: localReply.suggested_actions,
          mode: 'general',
        };
        updateMessagesAndStore([...updatedWithUser, assistantMsg]);
        setLoading(false);
      }, 300);
      return;
    }

    // Otherwise run cross-module governance RAG in selected language
    try {
      const res = await api.globalAssistantChat(q, language);
      const assistantMsg: Message = {
        role: 'assistant',
        content: res.answer,
        sources: res.sources,
        suggested_actions: res.suggested_actions,
        mode: 'document'
      };
      updateMessagesAndStore([...updatedWithUser, assistantMsg]);
    } catch (err: any) {
      const errorMsg: Message = {
        role: 'assistant',
        content: `I encountered an error: ${err.message}. Please ensure the backend server is running and try again.`,
        mode: 'general'
      };
      updateMessagesAndStore([...updatedWithUser, errorMsg]);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    handleSend(input);
  };

  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: '#0a1628' }}>
      {/* Header */}
      <div style={{ padding: '18px 32px', borderBottom: '1px solid rgba(255,255,255,0.05)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'rgba(11,29,53,0.4)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div style={{ width: 42, height: 42, borderRadius: 12, background: 'rgba(212,168,67,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#f0d078' }}>
            <Bot size={24} />
          </div>
          <div>
            <h1 style={{ fontSize: 18, fontWeight: 700, color: '#f1f5f9', margin: 0 }}>CivicLens AI Assistant</h1>
            <p style={{ color: '#64748b', fontSize: 12, margin: 0 }}>Cross-module intelligence: Documents, Meetings, Complaints, Schemes &amp; Navigation</p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 10px', borderRadius: 10, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)' }}>
            <Globe size={14} color="#f0d078" />
            <select
              value={language}
              onChange={e => setLanguage(e.target.value)}
              aria-label="Response Language"
              style={{ background: 'transparent', border: 'none', color: '#e2e8f0', fontSize: 12.5, fontWeight: 600, outline: 'none', cursor: 'pointer' }}
            >
              {ASSISTANT_LANGUAGES.map(lang => (
                <option key={lang.code} value={lang.code} style={{ background: '#0a1628', color: '#f1f5f9' }}>
                  {lang.label}
                </option>
              ))}
            </select>
          </div>

          {messages.length > 0 && (
            <button
              onClick={handleClearChat}
              className="btn-secondary"
              style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '6px 14px', color: '#94a3b8', borderColor: 'rgba(255,255,255,0.1)' }}
              title="Clear Chat History"
            >
              <Trash2 size={13} />
              Clear Chat
            </button>
          )}
        </div>
      </div>

      {/* Chat body */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '28px 32px', display: 'flex', flexDirection: 'column', gap: 20 }}>
        {messages.length === 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', flex: 1, textAlign: 'center', gap: 20 }}>
            <div style={{ width: 72, height: 72, borderRadius: '50%', background: 'rgba(212,168,67,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#f0d078' }}>
              <Sparkles size={36} />
            </div>
            <div>
              <h2 style={{ fontSize: 22, fontWeight: 700, color: '#f8fafc', marginBottom: 8 }}>Hello! How can I help you?</h2>
              <p style={{ color: '#64748b', fontSize: 14, maxWidth: 440, lineHeight: 1.6 }}>
                I can answer general questions, summarize your documents, or find specific information across all uploaded governance records.
              </p>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 8, maxWidth: 640 }}>
              {SUGGESTION_PROMPTS.map((hint, i) => (
                <button key={i} onClick={() => handleSend(hint)}
                  style={{ padding: '12px 16px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 12, color: '#94a3b8', fontSize: 13, textAlign: 'left', cursor: 'pointer', lineHeight: 1.4, transition: 'all 0.2s' }}
                  onMouseOver={e => { (e.currentTarget as HTMLButtonElement).style.background = 'rgba(255,255,255,0.06)'; (e.currentTarget as HTMLButtonElement).style.borderColor = 'rgba(212,168,67,0.3)'; }}
                  onMouseOut={e => { (e.currentTarget as HTMLButtonElement).style.background = 'rgba(255,255,255,0.03)'; (e.currentTarget as HTMLButtonElement).style.borderColor = 'rgba(255,255,255,0.07)'; }}>
                  {hint}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg, idx) => (
          <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: 8, alignSelf: msg.role === 'user' ? 'flex-end' : 'flex-start', width: '100%', maxWidth: msg.role === 'user' ? '80%' : '860px', margin: msg.role === 'assistant' ? '0 auto' : undefined }}>
            <FormattedMessage 
              content={msg.content}
              role={msg.role}
              sources={msg.sources}
            />
            {msg.role === 'assistant' && msg.suggested_actions && msg.suggested_actions.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingLeft: 44 }}>
                {msg.suggested_actions.map((act, aIdx) => (
                  <button
                    key={aIdx}
                    type="button"
                    onClick={() => router.push(act.route)}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      padding: '6px 12px', borderRadius: 10, fontSize: 12, fontWeight: 600,
                      background: 'rgba(212,168,67,0.12)', border: '1px solid rgba(212,168,67,0.3)',
                      color: '#f0d078', cursor: 'pointer', transition: 'all 0.15s',
                    }}
                    title={act.description || act.route}
                  >
                    <Compass size={13} />
                    <span>{act.label}</span>
                    <ArrowUpRight size={13} />
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div style={{ display: 'flex', gap: 12, alignSelf: 'flex-start' }}>
            <div style={{ width: 32, height: 32, borderRadius: 10, background: 'rgba(212,168,67,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#f0d078' }}>
              <Loader2 size={18} style={{ animation: 'spin 1s linear infinite' }} />
            </div>
            <div style={{ padding: '12px 18px', borderRadius: '18px 18px 18px 4px', background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', color: '#64748b', fontSize: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
              <BrainCircuit size={16} /> Querying documents, meetings, complaints &amp; schemes...
            </div>
          </div>
        )}
        <div ref={scrollRef} />
      </div>

      {/* Input area */}
      <div style={{ padding: '20px 32px 36px', borderTop: '1px solid rgba(255,255,255,0.05)', background: 'rgba(11,29,53,0.2)' }}>
        <form onSubmit={handleSubmit} style={{ maxWidth: 860, margin: '0 auto', position: 'relative' }}>
          <input
            className="input-field"
            placeholder="Ask across documents, meetings, complaints, schemes, or ask where to navigate..."
            value={input}
            onChange={e => setInput(e.target.value)}
            disabled={loading}
            style={{ height: 56, padding: '0 60px 0 22px', fontSize: 15, borderRadius: 16, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.1)' }}
          />
          <button type="submit" disabled={!input.trim() || loading}
            style={{ position: 'absolute', right: 10, top: 10, width: 36, height: 36, borderRadius: 10, background: input.trim() ? '#f0d078' : '#334155', border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: input.trim() ? 'pointer' : 'default', color: '#0a1628', transition: 'all 0.2s' }}>
            <Send size={16} />
          </button>
        </form>
        <p style={{ textAlign: 'center', color: '#475569', fontSize: 11, marginTop: 10 }}>
          CivicLens AI · Responses grounded in your governance records
        </p>
      </div>
    </div>
  );
}
