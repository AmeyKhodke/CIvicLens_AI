'use client';

import { useState } from 'react';
import { 
  FileText, Sparkles, Copy, Check, ListChecks, 
  Lightbulb, Layers, Globe, ChevronRight, Award, 
  DollarSign, CheckCircle2, Bookmark, Compass
} from 'lucide-react';
import FormattedMessage from '@/components/FormattedMessage';

interface ExecutiveSummaryViewProps {
  summary: string;
  title?: string;
  language?: string;
  pageCount?: number;
  fileName?: string;
}

export default function ExecutiveSummaryView({
  summary,
  title,
  language,
  pageCount,
  fileName
}: ExecutiveSummaryViewProps) {
  const [activeTab, setActiveTab] = useState<'all' | 'overview' | 'findings' | 'financial' | 'actions'>('all');
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(summary);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Helper to extract specific sections from summary
  const extractSection = (text: string, sectionType: string) => {
    if (!text) return '';
    const lines = text.split('\n');
    let captured: string[] = [];
    let isCapturing = false;

    for (const line of lines) {
      const lower = line.toLowerCase();
      const isHeader = line.trim().startsWith('#') || line.trim().startsWith('**') || line.includes('📌') || line.includes('🔍') || line.includes('💰') || line.includes('⚡');

      if (isHeader) {
        if (sectionType === 'overview' && (lower.includes('overview') || lower.includes('विहंगावलोकन') || lower.includes('सारांश') || lower.includes('context'))) {
          isCapturing = true;
          captured.push(line);
          continue;
        } else if (sectionType === 'findings' && (lower.includes('key finding') || lower.includes('key point') || lower.includes('निरीक्षणे') || lower.includes('मुद्दे'))) {
          isCapturing = true;
          captured.push(line);
          continue;
        } else if (sectionType === 'financial' && (lower.includes('financial') || lower.includes('budget') || lower.includes('आर्थिक') || lower.includes('expenditure'))) {
          isCapturing = true;
          captured.push(line);
          continue;
        } else if (sectionType === 'actions' && (lower.includes('action') || lower.includes('decision') || lower.includes('conclusion') || lower.includes('निर्णय') || lower.includes('कृती') || lower.includes('recommendation'))) {
          isCapturing = true;
          captured.push(line);
          continue;
        } else if (isCapturing) {
          isCapturing = false;
        }
      } else if (isCapturing) {
        captured.push(line);
      }
    }

    return captured.length > 0 ? captured.join('\n').trim() : '';
  };

  const getFilteredContent = () => {
    if (activeTab === 'all') return summary;
    if (activeTab === 'overview') return extractSection(summary, 'overview') || summary;
    if (activeTab === 'findings') return extractSection(summary, 'findings') || summary;
    if (activeTab === 'financial') return extractSection(summary, 'financial') || summary;
    if (activeTab === 'actions') return extractSection(summary, 'actions') || summary;
    return summary;
  };

  return (
    <div className="glass-card" style={{ padding: '22px 26px', borderRadius: 14, background: 'rgba(11, 19, 41, 0.65)', border: '1px solid rgba(255, 255, 255, 0.08)' }}>
      
      {/* ── Header Area ── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 36, height: 36, borderRadius: 8, background: 'rgba(240, 208, 120, 0.12)', border: '1px solid rgba(240, 208, 120, 0.25)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#f0d078' }}>
            <FileText size={18} />
          </div>
          <div>
            <h4 style={{ fontSize: 16, fontWeight: 700, color: '#f8fafc', margin: 0, letterSpacing: '-0.01em' }}>
              {title || fileName || 'Executive Summary'}
            </h4>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11.5, color: '#64748b', marginTop: 4 }}>
              {pageCount && <span>{pageCount} Pages</span>}
              {language && <span>Lang: {language.toUpperCase()}</span>}
              <span style={{ color: '#34d399', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                <Sparkles size={11} /> AI Synthesized
              </span>
            </div>
          </div>
        </div>

        {/* Copy Button */}
        <button
          onClick={handleCopy}
          className="btn-secondary"
          style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '6px 14px', borderRadius: 8 }}
        >
          {copied ? <Check size={13} color="#34d399" /> : <Copy size={13} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>

      {/* ── Section Filter Pills ── */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 18, borderBottom: '1px solid rgba(255, 255, 255, 0.06)', paddingBottom: 12, flexWrap: 'wrap' }}>
        {[
          { id: 'all', label: 'Executive Summary (All Sections)' },
          { id: 'overview', label: '📌 Overview' },
          { id: 'findings', label: '🔍 Key Points & Findings' },
          { id: 'financial', label: '💰 Financial Highlights' },
          { id: 'actions', label: '⚡ Decisions & Conclusion' }
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as any)}
            style={{
              padding: '5px 12px',
              borderRadius: 6,
              fontSize: 11.5,
              fontWeight: 600,
              border: activeTab === tab.id ? '1px solid rgba(240, 208, 120, 0.3)' : '1px solid rgba(255, 255, 255, 0.05)',
              background: activeTab === tab.id ? 'rgba(240, 208, 120, 0.12)' : 'rgba(255, 255, 255, 0.02)',
              color: activeTab === tab.id ? '#f0d078' : '#94a3b8',
              cursor: 'pointer',
              transition: 'all 0.15s ease'
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* ── Rendered Summary Body ── */}
      <div style={{ fontSize: 13, lineHeight: 1.6, color: '#cbd5e1' }}>
        <FormattedMessage content={getFilteredContent()} role="assistant" />
      </div>

    </div>
  );
}
