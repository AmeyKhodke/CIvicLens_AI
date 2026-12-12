/* API client utility for the frontend. */

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

export function getAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  // Clear legacy persistent token from localStorage so opening the app always requires login
  if (localStorage.getItem('token')) {
    localStorage.removeItem('token');
  }
  return sessionStorage.getItem('token');
}

export function setAuthToken(token: string): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem('token');
  sessionStorage.setItem('token', token);
  window.dispatchEvent(new Event('auth-change'));
}

export function clearAuthToken(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem('token');
  sessionStorage.removeItem('token');
  window.dispatchEvent(new Event('auth-change'));
}

export function getTokenRole(): string | null {
  const token = getAuthToken();
  if (!token) return null;
  try {
    const parts = token.split('.');
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64));
    return payload?.role ? String(payload.role).toLowerCase() : null;
  } catch {
    return null;
  }
}

interface RequestOptions {
  method?: string;
  body?: any;
  headers?: Record<string, string>;
  responseType?: 'json' | 'blob';
}

class ApiClient {
  private baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  private getToken(): string | null {
    return getAuthToken();
  }

  private getHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...extra,
    };
    const token = this.getToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  }

  async request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
    const { method = 'GET', body, headers } = options;
    const url = `${this.baseUrl}${endpoint}`;

    const fetchOptions: RequestInit = {
      method,
      headers: body instanceof FormData
        ? { Authorization: `Bearer ${this.getToken() || ''}` }
        : this.getHeaders(headers),
    };

    if (body) {
      fetchOptions.body = body instanceof FormData ? body : JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await fetch(url, fetchOptions);
    } catch (netErr: any) {
      const errorObj: any = new Error(
        `Unable to connect to backend at ${this.baseUrl}. Please ensure the backend server (FastAPI) is running.`
      );
      errorObj.status = 0;
      errorObj.isNetworkError = true;
      throw errorObj;
    }

    if (!response.ok) {
      if (response.status === 401 && endpoint !== '/auth/login') {
        clearAuthToken();
      }
      const error = await response.json().catch(() => ({ detail: 'Request failed' }));
      const errorObj: any = new Error(error.detail || `HTTP ${response.status}`);
      errorObj.status = response.status;
      throw errorObj;
    }

    // Handle blob responses for file downloads
    if (options.responseType === 'blob') {
      return response.blob() as any;
    }
    const contentType = response.headers.get('content-type');
    const contentDisposition = response.headers.get('content-disposition') || '';
    if (
      contentDisposition.includes('attachment') ||
      (contentType &&
        (contentType.includes('pdf') ||
          contentType.includes('octet') ||
          contentType.includes('word') ||
          contentType.includes('audio') ||
          contentType.includes('video') ||
          contentType.includes('webm') ||
          contentType.includes('text/csv')))
    ) {
      return response.blob() as any;
    }

    return response.json();
  }

  // ── Auth & Users ──
  async login(username: string, password: string) {
    return this.request<{access_token: string; user: any}>('/auth/login', {
      method: 'POST',
      body: { username, password },
    });
  }

  async register(data: { username: string; email: string; password: string; full_name: string; designation?: string; department?: string; role?: string; contact?: string }) {
    return this.request<any>('/auth/register', {
      method: 'POST',
      body: data,
    });
  }

  async citizenRegister(data: { username: string; email: string; password: string; full_name: string; contact?: string; ward_or_location?: string }) {
    return this.request<any>('/auth/citizen/register', {
      method: 'POST',
      body: data,
    });
  }

  async forgotPassword(username_or_email: string) {
    return this.request<{ success: boolean; message: string; demo_reset_code?: string; username?: string }>('/auth/forgot-password', {
      method: 'POST',
      body: { username_or_email },
    });
  }

  async resetPassword(data: { username_or_email: string; reset_code: string; new_password: string }) {
    return this.request<{ success: boolean; message: string }>('/auth/reset-password', {
      method: 'POST',
      body: data,
    });
  }

  async getProfile() {
    return this.request<any>('/auth/me');
  }

  async logout() {
    try {
      await this.request<any>('/auth/logout', { method: 'POST' });
    } catch (e) {
      // Ignore network errors on logout
    } finally {
      clearAuthToken();
    }
  }

  async getSessionInfo() {
    return this.request<any>('/auth/session');
  }

  async getUsers(params?: { role?: string; search?: string }) {
    const cleanParams: Record<string, string> = {};
    if (params?.role && params.role !== 'all') cleanParams.role = params.role;
    if (params?.search) cleanParams.search = params.search;
    const query = new URLSearchParams(cleanParams).toString();
    return this.request<any[]>(`/auth/users${query ? '?' + query : ''}`);
  }

  async createUser(data: any) {
    return this.request<any>('/auth/users', {
      method: 'POST',
      body: data,
    });
  }

  async updateUser(userId: string, data: any) {
    return this.request<any>(`/auth/users/${userId}`, {
      method: 'PUT',
      body: data,
    });
  }

  async adminResetPassword(userId: string, new_password: string) {
    return this.request<any>(`/auth/users/${userId}/reset-password`, {
      method: 'POST',
      body: { new_password },
    });
  }

  async deleteUser(userId: string) {
    return this.request<any>(`/auth/users/${userId}`, {
      method: 'DELETE',
    });
  }

  // ── Meetings ──
  async getMeetings(params?: { status?: string; search?: string }) {
    const cleanParams: Record<string, string> = {};
    if (params?.status && params.status.trim() && params.status !== 'all' && params.status !== 'undefined') {
      cleanParams.status = params.status.trim();
    }
    if (params?.search && params.search.trim()) {
      cleanParams.search = params.search.trim();
    }
    const query = new URLSearchParams(cleanParams).toString();
    return this.request<any[]>(`/meetings/${query ? '?' + query : ''}`);
  }

  async getMeeting(id: string) {
    return this.request<any>(`/meetings/${id}`);
  }

  async createMeeting(data: any) {
    return this.request<any>('/meetings/', { method: 'POST', body: data });
  }

  async updateMeeting(id: string, data: any) {
    return this.request<any>(`/meetings/${id}`, { method: 'PUT', body: data });
  }

  async deleteMeeting(id: string) {
    return this.request<any>(`/meetings/${id}`, { method: 'DELETE' });
  }

  async uploadMeetingAudio(meetingId: string, file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return this.request<any>(`/meetings/${meetingId}/upload`, {
      method: 'POST',
      body: formData,
    });
  }

  async uploadAudio(meetingId: string, file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return this.request<any>(`/meetings/${meetingId}/upload`, {
      method: 'POST',
      body: formData,
    });
  }

  async uploadAgenda(meetingId: string, file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return this.request<any>(`/meetings/${meetingId}/upload-agenda`, {
      method: 'POST',
      body: formData,
    });
  }

  async fetchMeetingAudio(meetingId: string) {
    return this.request<Blob>(`/meetings/${meetingId}/audio`);
  }

  // ── Transcription & Live Recording ──
  async transcribe(meetingId: string) {
    return this.request<any>(`/meetings/${meetingId}/transcribe`, { method: 'POST' });
  }

  async startLiveRecording(meetingId: string, reset: boolean = false) {
    return this.request<any>(`/meetings/${meetingId}/live/start?reset=${reset}`, { method: 'POST' });
  }

  async uploadLiveAudioChunk(
    meetingId: string,
    audioBlob: Blob,
    offsetSeconds: number,
    speaker: string = 'Speaker 1',
    speakerLabel: string = 'SPEAKER_00'
  ) {
    const formData = new FormData();
    formData.append('file', audioBlob, 'live_chunk.webm');
    formData.append('offset_seconds', String(offsetSeconds));
    formData.append('speaker', speaker);
    formData.append('speaker_label', speakerLabel);
    return this.request<any[]>(`/meetings/${meetingId}/live/chunk`, {
      method: 'POST',
      body: formData,
    });
  }

  async stopLiveRecording(
    meetingId: string,
    masterBlob?: Blob | null,
    durationSeconds: number = 0,
    baselineSegmentCount: number = 0
  ) {
    const formData = new FormData();
    if (masterBlob && masterBlob.size > 0) {
      formData.append('file', masterBlob, 'live_recording.webm');
    }
    formData.append('duration_seconds', String(Math.max(0, Math.round(durationSeconds))));
    formData.append('baseline_segment_count', String(Math.max(0, Math.round(baselineSegmentCount))));
    return this.request<any>(`/meetings/${meetingId}/live/stop`, {
      method: 'POST',
      body: formData,
    });
  }

  async getTranscript(meetingId: string) {
    return this.request<any[]>(`/meetings/${meetingId}/transcript`);
  }

  async mapSpeakers(meetingId: string, mappings: Record<string, string>) {
    return this.request<any>(`/meetings/${meetingId}/speakers`, {
      method: 'PUT',
      body: { mappings },
    });
  }

  async updateSegmentSpeaker(meetingId: string, segmentId: string, speaker: string, speakerLabel?: string) {
    const formData = new FormData();
    formData.append('speaker', speaker);
    if (speakerLabel) formData.append('speaker_label', speakerLabel);
    return this.request<any>(`/meetings/${meetingId}/segments/${segmentId}/speaker`, {
      method: 'PUT',
      body: formData,
    });
  }

  // ── Summary ──
  async summarize(meetingId: string, summaryType: string = 'detailed', language: string = 'en') {
    return this.request<any>(`/meetings/${meetingId}/summarize`, {
      method: 'POST',
      body: { summary_type: summaryType, language },
    });
  }

  async getSummaries(meetingId: string) {
    return this.request<any[]>(`/meetings/${meetingId}/summary`);
  }

  async editSummary(meetingId: string, summaryId: string, data: any) {
    return this.request<any>(`/meetings/${meetingId}/summary/${summaryId}`, {
      method: 'PUT',
      body: data,
    });
  }

  // ── Actions ──
  async getActions(meetingId: string) {
    return this.request<any[]>(`/meetings/${meetingId}/actions`);
  }

  async updateAction(actionId: string, data: any) {
    return this.request<any>(`/actions/${actionId}`, { method: 'PUT', body: data });
  }

  async getActionsDashboard() {
    return this.request<any[]>('/actions/dashboard');
  }

  // ── Chat ──
  async chat(meetingId: string, question: string, language: string = 'en') {
    return this.request<{answer: string; sources: any[]}>(`/meetings/${meetingId}/chat`, {
      method: 'POST',
      body: { question, language },
    });
  }

  // ── Documents ──
  async getDocuments(params?: { search?: string; category?: string; confidentiality?: string }) {
    const cleanParams: Record<string, string> = {};
    if (params?.search?.trim()) cleanParams.search = params.search.trim();
    if (params?.category && params.category !== 'all') cleanParams.category = params.category;
    if (params?.confidentiality && params.confidentiality !== 'all') cleanParams.confidentiality = params.confidentiality;
    const query = new URLSearchParams(cleanParams).toString();
    return this.request<any[]>(`/api/documents/${query ? '?' + query : ''}`);
  }

  async getDocument(id: string) {
    return this.request<any>(`/api/documents/${id}`);
  }

  async uploadDocument(
    file: File,
    title?: string,
    language: string = 'en',
    category: string = 'auto',
    confidentiality: string = 'internal'
  ) {
    const formData = new FormData();
    formData.append('file', file);
    if (title) formData.append('title', title);
    formData.append('language', language);
    formData.append('category', category || 'auto');
    formData.append('confidentiality', confidentiality || 'internal');
    return this.request<any>('/api/documents/upload', {
      method: 'POST',
      body: formData,
    });
  }

  async updateDocument(id: string, data: { title?: string; category?: string; confidentiality?: string; keywords?: string[] }) {
    return this.request<any>(`/api/documents/${id}`, {
      method: 'PUT',
      body: data,
    });
  }

  async reclassifyDocument(id: string) {
    return this.request<any>(`/api/documents/${id}/reclassify`, {
      method: 'POST',
    });
  }

  async reclassifyAllDocuments() {
    return this.request<any[]>('/api/documents/auto-classify-all', {
      method: 'POST',
    });
  }

  async chatWithDocument(documentId: string, question: string, language: string = 'en') {
    return this.request<any>(`/api/documents/${documentId}/chat`, {
      method: 'POST',
      body: { question, language },
    });
  }

  async deleteDocument(id: string) {
    return this.request<any>(`/api/documents/${id}`, { method: 'DELETE' });
  }

  async globalAssistantChat(question: string, language: string = 'en') {
    return this.request<any>('/api/documents/assistant/chat', {
      method: 'POST',
      body: { question, language },
    });
  }

  // ── RAG Evaluation (RAGAS) ──
  async evaluateDocument(documentId: string, options?: { custom_questions?: any[]; top_k?: number }) {
    return this.request<any>(`/api/documents/${documentId}/evaluate`, {
      method: 'POST',
      body: options || {},
    });
  }

  async getDocumentEvaluation(documentId: string) {
    return this.request<any>(`/api/documents/${documentId}/evaluation`);
  }

  // ── Export & Governance Reports ──
  async exportMeeting(meetingId: string, format: string = 'json') {
    return this.request<any>(`/meetings/${meetingId}/export?format=${format}`, {
      responseType: format === 'json' ? 'json' : 'blob',
    });
  }

  async exportDocumentReport(documentId: string, format: 'pdf' | 'docx' | 'xlsx' | 'json' = 'pdf') {
    return this.request<any>(`/api/documents/${documentId}/export?format=${format}`, {
      responseType: format === 'json' ? 'json' : 'blob',
    });
  }

  async getReportsOverview() {
    return this.request<any>('/api/reports/overview');
  }

  async exportGovernanceReport(
    reportType: 'documents' | 'analytics' | 'complaints' | 'schemes',
    format: 'pdf' | 'docx' | 'xlsx' | 'json' = 'xlsx',
    params?: { category?: string; status?: string }
  ) {
    const cleanParams: Record<string, string> = { format };
    if (params?.category && params.category !== 'all') cleanParams.category = params.category;
    if (params?.status && params.status !== 'all') cleanParams.status = params.status;
    const query = new URLSearchParams(cleanParams).toString();
    return this.request<any>(`/api/reports/${reportType}/export?${query}`, {
      responseType: format === 'json' ? 'json' : 'blob',
    });
  }

  // ── Citizen Complaints & Government Schemes ──
  async listComplaints(params?: { status?: string; department?: string }) {
    const cleanParams: Record<string, string> = {};
    if (params?.status && params.status !== 'all') cleanParams.status = params.status;
    if (params?.department && params.department !== 'all') cleanParams.department = params.department;
    const query = new URLSearchParams(cleanParams).toString();
    return this.request<any[]>(`/api/reports/complaints${query ? '?' + query : ''}`);
  }

  async createComplaint(data: any) {
    return this.request<any>('/api/reports/complaints', { method: 'POST', body: data });
  }

  async updateComplaint(id: string, data: any) {
    return this.request<any>(`/api/reports/complaints/${id}`, { method: 'PUT', body: data });
  }

  async listSchemes(status?: string) {
    const query = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
    return this.request<any[]>(`/api/reports/schemes${query}`);
  }

  async createScheme(data: any) {
    return this.request<any>('/api/reports/schemes', { method: 'POST', body: data });
  }

  async updateScheme(id: string, data: any) {
    return this.request<any>(`/api/reports/schemes/${id}`, { method: 'PUT', body: data });
  }

  // ── Isolated Citizen Grievance Portal ──
  async listMyComplaints(status?: string) {
    const query = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
    return this.request<any[]>(`/api/citizen/complaints${query}`);
  }

  async submitCitizenComplaint(data: { title: string; description?: string; ward_or_location?: string; contact?: string; citizen_name?: string }) {
    return this.request<any>('/api/citizen/complaints', { method: 'POST', body: data });
  }

  async trackCitizenComplaint(trackingCode: string) {
    return this.request<any>(`/api/citizen/complaints/track/${encodeURIComponent(trackingCode.trim())}`);
  }

  // ── Audit Trails (Admin Only) ──
  async getAuditLogs(params?: {
    user_id?: string;
    action?: string;
    resource_type?: string;
    start_date?: string;
    end_date?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }) {
    const cleanParams: Record<string, string> = {};
    if (params?.user_id && params.user_id !== 'all') cleanParams.user_id = params.user_id;
    if (params?.action && params.action !== 'all') cleanParams.action = params.action;
    if (params?.resource_type && params.resource_type !== 'all') cleanParams.resource_type = params.resource_type;
    if (params?.start_date) cleanParams.start_date = params.start_date;
    if (params?.end_date) cleanParams.end_date = params.end_date;
    if (params?.search?.trim()) cleanParams.search = params.search.trim();
    if (params?.limit !== undefined) cleanParams.limit = String(params.limit);
    if (params?.offset !== undefined) cleanParams.offset = String(params.offset);
    const query = new URLSearchParams(cleanParams).toString();
    return this.request<any>(`/audit-logs${query ? '?' + query : ''}`);
  }

  async exportAuditLogs(params?: {
    format?: 'csv' | 'json';
    user_id?: string;
    action?: string;
    resource_type?: string;
    start_date?: string;
    end_date?: string;
    search?: string;
  }) {
    const cleanParams: Record<string, string> = { format: params?.format || 'csv' };
    if (params?.user_id && params.user_id !== 'all') cleanParams.user_id = params.user_id;
    if (params?.action && params.action !== 'all') cleanParams.action = params.action;
    if (params?.resource_type && params.resource_type !== 'all') cleanParams.resource_type = params.resource_type;
    if (params?.start_date) cleanParams.start_date = params.start_date;
    if (params?.end_date) cleanParams.end_date = params.end_date;
    if (params?.search?.trim()) cleanParams.search = params.search.trim();
    const query = new URLSearchParams(cleanParams).toString();
    return this.request<Blob>(`/audit-logs/export?${query}`, { responseType: 'blob' });
  }
}

export const api = new ApiClient(API_BASE);
export default api;
