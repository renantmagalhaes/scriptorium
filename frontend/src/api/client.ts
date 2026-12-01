import axios from 'axios'

export const api = axios.create({ baseURL: '/api' })

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token')
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

api.interceptors.response.use(
  (r) => r,
  (error) => {
    const url = error.config?.url ?? ''
    if (error.response?.status === 401 && !url.includes('/auth/login')) {
      localStorage.removeItem('token')
      if (window.location.pathname !== '/login') {
        window.location.href = '/login'
      }
    }
    return Promise.reject(error)
  },
)

/** Client-side check that a JWT exists, is structurally valid, and has not expired. */
export function isTokenValid(token: string | null): boolean {
  if (!token) return false
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return false
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
    const payload = JSON.parse(atob(padded)) as { exp?: number }
    if (typeof payload.exp !== 'number') return false
    return payload.exp * 1000 > Date.now()
  } catch {
    return false
  }
}

export const verifyAuth = () =>
  api.get<{ username: string }>('/auth/verify').then((r) => r.data)

// ─── Types ────────────────────────────────────────────────────────────────────

export interface SearchResult {
  doc_id: number
  path: string
  status: string
  ocr_completed_at: string | null
  updated_at: string
  snippet: string  // safe HTML with <mark> highlights
  rank: number
}

export interface SearchResponse {
  results: SearchResult[]
  total: number
  query: string
  page: number
  limit: number
}

export type DocStatus = 'done' | 'pending' | 'processing' | 'error'

export interface StatusCount {
  status: DocStatus | string
  count: number
}

export interface JobEntry {
  id: number
  path: string
  status: DocStatus
  error_detail: string | null
  error_count: number
  ocr_completed_at: string | null
  updated_at: string
}

export interface StatusResponse {
  counts: StatusCount[]
  jobs: JobEntry[]
  total_filtered: number
  total_documents: number
  total_extractions: number
  total_errors: number
  total_excluded: number
  max_attempts: number
  page: number
  limit: number
}

export interface ExcludedFileEntry {
  id: number
  path: string
  reason: string | null
  error_count: number
  auto_added: boolean
  created_at: string
}

export interface ExcludedSummaryResponse {
  total: number
  auto_count: number
  manual_count: number
}

export interface ExcludedFilesResponse {
  items: ExcludedFileEntry[]
  total: number
  filtered_total: number
  auto_count: number
  manual_count: number
  page: number
  limit: number
}

export type RestoreExclusionsMode = 'ids' | 'all' | 'auto' | 'manual' | 'pattern'

export interface RestoreExclusionsParams {
  ids?: number[]
  mode?: RestoreExclusionsMode
  pattern?: string
  dry_run?: boolean
}

// ─── API calls ────────────────────────────────────────────────────────────────

export interface BrowseItem {
  id: number
  path: string
  status: string
}

export interface BrowseResponse {
  items: BrowseItem[]
}

export interface ExtractionPage {
  id: number
  page: number | null
  text: string
  original_text: string | null
}

export interface ExtractionListResponse {
  doc_id: number
  path: string
  pages: ExtractionPage[]
}

export const fetchExtractions = (docId: number) =>
  api.get<ExtractionListResponse>(`/extractions/${docId}`).then((r) => r.data)

export const updateExtraction = (extractionId: number, text: string) =>
  api.patch<ExtractionPage>(`/extractions/${extractionId}`, { text }).then((r) => r.data)

export const searchDocs = (q: string, page = 1, limit = 20, signal?: AbortSignal) =>
  api
    .get<SearchResponse>('/search', { params: { q, page, limit }, signal })
    .then((r) => r.data)

export const fetchStatus = (statuses: DocStatus[], page = 1, limit = 50) =>
  api
    .get<StatusResponse>('/status', {
      params: { statuses: statuses.join(','), page, limit },
    })
    .then((r) => r.data)

export const excludeDocuments = (params: { ids?: number[]; exclude_all_errors?: boolean }) =>
  api.post<{ excluded: number }>('/status/exclude', params).then((r) => r.data)

export const fetchBrowse = () =>
  api.get<BrowseResponse>('/browse').then((r) => r.data)

export const loginRequest = (username: string, password: string) => {
  const form = new URLSearchParams()
  form.append('username', username)
  form.append('password', password)
  return api
    .post<{ access_token: string; token_type: string }>('/auth/login', form, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    .then((r) => r.data)
}

export interface AdminSettings {
  preserve_catalog: boolean
}

export interface OrphanDoc {
  id: number
  path: string
  status: string
  ocr_completed_at: string | null
  extraction_count: number
}

export interface OrphansResponse {
  orphans: OrphanDoc[]
  total: number
}

export const triggerScan = () =>
  api.post<{ triggered: boolean }>('/admin/scan').then(r => r.data)

export const retryFailedJobs = () =>
  api.post<{ retried: number }>('/admin/retry-failed').then(r => r.data)

export const fetchAdminSettings = () =>
  api.get<AdminSettings>('/admin/settings').then(r => r.data)

export const fetchOrphans = () =>
  api.get<OrphansResponse>('/admin/orphans').then(r => r.data)

export const purgeOrphans = (ids: number[]) =>
  api.post<{ deleted: number }>('/admin/purge', { ids }).then(r => r.data)

export interface CacheStats {
  entries: number
  version: number
  ttl_days: number
}

export const fetchCacheStats = () =>
  api.get<CacheStats>('/admin/cache/stats').then(r => r.data)

export const resetSearchCache = () =>
  api.post<{ cleared: number; version: number }>('/admin/cache/reset').then(r => r.data)

export const fetchExclusionsSummary = () =>
  api.get<ExcludedSummaryResponse>('/admin/exclusions/summary').then(r => r.data)

export const fetchExclusions = (q = '', page = 1, limit = 50) =>
  api
    .get<ExcludedFilesResponse>('/admin/exclusions', {
      params: { q: q || undefined, page, limit },
    })
    .then(r => r.data)

export const removeExclusions = (params: RestoreExclusionsParams | number[]) => {
  const payload: RestoreExclusionsParams = Array.isArray(params)
    ? { ids: params, mode: 'ids' }
    : params
  return api
    .post<{ removed: number; matched: number }>('/admin/exclusions/remove', payload)
    .then(r => r.data)
}

/** Encode a corpus-relative path for use in URLs (encode segments, keep slashes). */
export const encPath = (path: string) =>
  path.split('/').map(encodeURIComponent).join('/')

/** URL for inline browser rendering — uses ?token= so <iframe>/<img> work. */
export const viewUrl = (path: string) => {
  const token = localStorage.getItem('token') ?? ''
  return `/api/files/view/${encPath(path)}?token=${encodeURIComponent(token)}`
}

/** Programmatic download via axios so the auth header is included. */
export async function downloadFile(path: string, filename: string): Promise<void> {
  const resp = await api.get<Blob>(`/files/${encPath(path)}`, { responseType: 'blob' })
  const url = URL.createObjectURL(resp.data)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
