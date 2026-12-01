import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  Ban,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  DatabaseZap,
  FileX,
  Loader2,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Search,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import {
  fetchAdminSettings,
  fetchCacheStats,
  fetchExclusions,
  fetchExclusionsSummary,
  fetchOrphans,
  purgeOrphans,
  removeExclusions,
  resetSearchCache,
  retryFailedJobs,
  triggerScan,
} from '../api/client'
import type { OrphanDoc, RestoreExclusionsMode, RestoreExclusionsParams } from '../api/client'

type AdminTab = 'maintenance' | 'exclusions'

// ─── Confirm dialog (two-step) ────────────────────────────────────────────────

function ConfirmDelete({
  count,
  onConfirmed,
  onCancel,
}: {
  count: number
  onConfirmed: () => void
  onCancel: () => void
}) {
  const [step, setStep]   = useState<1 | 2>(1)
  const [typed, setTyped] = useState('')

  if (step === 1) {
    return (
      <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-5 flex flex-col gap-4">
        <div className="flex gap-3">
          <AlertTriangle size={20} className="text-red-500 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-red-500 text-sm">
              Delete {count} document{count !== 1 ? 's' : ''} from the search index?
            </p>
            <p className="text-sm text-slate-600 mt-1">
              This removes the catalog entry and all extracted text for each file.
              The original files on disk are <strong>not affected</strong>.
              This cannot be undone.
            </p>
          </div>
        </div>
        <div className="flex gap-2 justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 rounded-lg text-sm border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 transition-colors font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => setStep(2)}
            className="px-3 py-1.5 rounded-lg text-sm bg-red-600 text-white hover:bg-red-700 transition-colors font-medium"
          >
            Continue
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-5 flex flex-col gap-4">
      <div className="flex gap-3">
        <AlertTriangle size={20} className="text-red-500 shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold text-red-500 text-sm">Final confirmation</p>
          <p className="text-sm text-slate-600 mt-1">
            Type <span className="font-mono font-bold text-slate-800">DELETE</span> to permanently
            remove {count} document{count !== 1 ? 's' : ''} from the index.
          </p>
        </div>
      </div>
      <input
        type="text"
        value={typed}
        onChange={e => setTyped(e.target.value)}
        placeholder="Type DELETE"
        className="w-full px-3 py-2 rounded-lg border border-red-500/40 bg-white text-slate-900 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-red-500"
        autoFocus
      />
      <div className="flex gap-2 justify-end">
        <button
          type="button"
          onClick={onCancel}
          className="px-3 py-1.5 rounded-lg text-sm border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 transition-colors font-medium"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={typed !== 'DELETE'}
          onClick={onConfirmed}
          className="px-3 py-1.5 rounded-lg text-sm bg-red-600 text-white hover:bg-red-700 transition-colors font-medium disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Confirm delete
        </button>
      </div>
    </div>
  )
}

// ─── Exclusion List Tab ───────────────────────────────────────────────────────

function ExclusionListTab() {
  const queryClient = useQueryClient()
  const [listExpanded, setListExpanded] = useState(false)
  const [searchInput, setSearchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [page, setPage] = useState(1)
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())

  const [patternInput, setPatternInput] = useState('')
  const [pendingConfirm, setPendingConfirm] = useState<{
    mode: RestoreExclusionsMode
    pattern?: string
    matchedCount: number
    label: string
  } | null>(null)
  const [checkingMatches, setCheckingMatches] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [restoreBanner, setRestoreBanner] = useState<string | null>(null)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const limit = 50

  useEffect(() => {
    const t = setTimeout(() => {
      setSearchQuery(searchInput.trim())
      setPage(1)
      setSelectedIds(new Set())
    }, 300)
    return () => clearTimeout(t)
  }, [searchInput])

  const {
    data: summary,
    isLoading: loadingSummary,
    refetch: refetchSummary,
    isFetching: fetchingSummary,
  } = useQuery({
    queryKey: ['admin-exclusions-summary'],
    queryFn: fetchExclusionsSummary,
  })

  const {
    data: listData,
    isLoading: loadingList,
    isFetching: fetchingList,
  } = useQuery({
    queryKey: ['admin-exclusions', searchQuery, page],
    queryFn: () => fetchExclusions(searchQuery, page, limit),
    enabled: listExpanded,
    placeholderData: (prev) => prev,
  })

  const totalExcluded = summary?.total ?? 0
  const autoCount = summary?.auto_count ?? 0
  const manualCount = summary?.manual_count ?? 0

  const items = listData?.items ?? []
  const filteredTotal = listData?.filtered_total ?? 0
  const totalPages = Math.max(1, Math.ceil(filteredTotal / limit))
  const startIndex = filteredTotal > 0 ? (page - 1) * limit + 1 : 0
  const endIndex = Math.min(page * limit, filteredTotal)
  const allOnPageSelected = items.length > 0 && items.every((e) => selectedIds.has(e.id))

  function toggleAllOnPage() {
    if (allOnPageSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        items.forEach((e) => next.delete(e.id))
        return next
      })
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        items.forEach((e) => next.add(e.id))
        return next
      })
    }
  }

  function toggleRow(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  async function executeRestore(params: RestoreExclusionsParams) {
    setRestoring(true)
    setRestoreBanner(null)
    setRestoreError(null)
    try {
      const res = await removeExclusions(params)
      setPendingConfirm(null)
      if (params.ids) {
        setSelectedIds((prev) => {
          const next = new Set(prev)
          params.ids!.forEach((id) => next.delete(id))
          return next
        })
      } else {
        setSelectedIds(new Set())
      }
      setPage(1)
      setRestoreBanner(
        res.removed > 0
          ? `Restored ${res.removed.toLocaleString()} file${res.removed !== 1 ? 's' : ''} from the exclusion list and triggered a corpus scan.`
          : 'No matching excluded files found.',
      )
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-exclusions-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-exclusions'] }),
        queryClient.invalidateQueries({ queryKey: ['status'] }),
      ])
    } catch {
      setRestoreError('Failed to restore files from exclusion list — please try again.')
    } finally {
      setRestoring(false)
    }
  }

  async function previewPatternRestore() {
    const pat = patternInput.trim()
    if (!pat) return
    setCheckingMatches(true)
    setRestoreError(null)
    setRestoreBanner(null)
    try {
      const res = await removeExclusions({ mode: 'pattern', pattern: pat, dry_run: true })
      if (res.matched === 0) {
        setRestoreBanner(`No excluded files match "${pat}".`)
        setPendingConfirm(null)
      } else {
        setPendingConfirm({
          mode: 'pattern',
          pattern: pat,
          matchedCount: res.matched,
          label: `matching "${pat}"`,
        })
      }
    } catch {
      setRestoreError('Failed to check matching excluded files — please try again.')
    } finally {
      setCheckingMatches(false)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Summary bar (lightweight count-only, safe for millions of rows) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-2xl font-bold text-slate-800">
            {loadingSummary ? '—' : totalExcluded.toLocaleString()}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">Total excluded files</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-2xl font-bold text-amber-500">
            {loadingSummary ? '—' : autoCount.toLocaleString()}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">Auto-blocked (5 attempts)</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-2xl font-bold text-slate-800">
            {loadingSummary ? '—' : manualCount.toLocaleString()}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">Manually excluded</p>
        </div>
      </div>

      {restoreError && (
        <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-4 py-3 text-sm text-red-500">
          {restoreError}
        </div>
      )}

      {restoreBanner && (
        <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-4 py-3 text-sm text-emerald-500 font-medium">
          {restoreBanner}
        </div>
      )}

      {/* Quick Restore outside expanding the main list */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-semibold text-slate-800 text-sm flex items-center gap-2">
              <RotateCcw size={15} className="text-indigo-600" />
              Quick restore
            </p>
            <p className="text-xs text-slate-400 mt-0.5">
              Restore excluded files directly by path, folder pattern, or category without loading the full list.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              refetchSummary()
              if (listExpanded) queryClient.invalidateQueries({ queryKey: ['admin-exclusions'] })
            }}
            disabled={fetchingSummary || fetchingList}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 transition-colors font-medium disabled:opacity-50 shrink-0"
          >
            <RefreshCw size={12} className={fetchingSummary || fetchingList ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>

        {/* Restore by path / pattern */}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            previewPatternRestore()
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <div className="relative flex-1">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
              type="text"
              value={patternInput}
              onChange={(e) => setPatternInput(e.target.value)}
              placeholder="Paste exact path or folder/filename pattern (e.g. Rockstar Games/)"
              disabled={totalExcluded === 0 || restoring}
              className="w-full pl-9 pr-8 py-2 rounded-lg border border-slate-300 bg-slate-50 text-slate-900 placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 disabled:opacity-50"
            />
            {patternInput && (
              <button
                type="button"
                onClick={() => setPatternInput('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X size={14} />
              </button>
            )}
          </div>
          <button
            type="submit"
            disabled={!patternInput.trim() || totalExcluded === 0 || checkingMatches || restoring}
            className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-sm bg-indigo-600 text-white hover:bg-indigo-700 transition-colors font-medium disabled:opacity-50 shrink-0"
          >
            {checkingMatches ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
            Restore matching
          </button>
        </form>

        {/* Category bulk restore buttons */}
        {totalExcluded > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-200">
            <span className="text-xs text-slate-400 mr-1">Bulk restore:</span>
            {manualCount > 0 && (
              <button
                type="button"
                disabled={restoring}
                onClick={() =>
                  setPendingConfirm({
                    mode: 'manual',
                    matchedCount: manualCount,
                    label: 'manually excluded',
                  })
                }
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 font-medium transition-colors disabled:opacity-50"
              >
                <RotateCcw size={12} />
                Restore manual ({manualCount.toLocaleString()})
              </button>
            )}
            {autoCount > 0 && (
              <button
                type="button"
                disabled={restoring}
                onClick={() =>
                  setPendingConfirm({
                    mode: 'auto',
                    matchedCount: autoCount,
                    label: 'auto-blocked',
                  })
                }
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border border-amber-500/40 bg-amber-500/10 text-amber-500 hover:bg-amber-500/20 font-medium transition-colors disabled:opacity-50"
              >
                <RotateCcw size={12} />
                Restore auto-blocked ({autoCount.toLocaleString()})
              </button>
            )}
            <button
              type="button"
              disabled={restoring}
              onClick={() =>
                setPendingConfirm({
                  mode: 'all',
                  matchedCount: totalExcluded,
                  label: 'all excluded',
                })
              }
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border border-red-500/30 text-red-500 hover:bg-red-500/10 font-medium transition-colors disabled:opacity-50"
            >
              <RotateCcw size={12} />
              Restore all ({totalExcluded.toLocaleString()})
            </button>
          </div>
        )}

        {/* Inline confirmation for quick/bulk restore */}
        {pendingConfirm && (
          <div className="rounded-lg border border-indigo-600/30 bg-indigo-50 p-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-800">
              Restore{' '}
              <span className="font-bold">{pendingConfirm.matchedCount.toLocaleString()}</span>{' '}
              {pendingConfirm.label} file{pendingConfirm.matchedCount !== 1 ? 's' : ''} and trigger a corpus scan?
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                disabled={restoring}
                className="px-3 py-1.5 rounded-lg text-xs border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() =>
                  executeRestore({
                    mode: pendingConfirm.mode,
                    pattern: pendingConfirm.pattern,
                  })
                }
                disabled={restoring}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-indigo-600 text-white hover:bg-indigo-700 font-semibold disabled:opacity-50"
              >
                {restoring ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
                Confirm restore
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Collapsible main list (lazy-loaded & paginated only when expanded) */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <button
          type="button"
          onClick={() => setListExpanded((v) => !v)}
          aria-expanded={listExpanded}
          className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
        >
          <div>
            <p className="font-semibold text-slate-800 text-sm flex items-center gap-2">
              <Ban size={15} className="text-slate-400" />
              Excluded files list
              <span className="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 font-semibold">
                {totalExcluded.toLocaleString()}
              </span>
            </p>
            <p className="text-xs text-slate-400 mt-0.5">
              {listExpanded
                ? 'Showing paginated entries (50 per page). Search or select rows to restore.'
                : 'Collapsed by default for large lists — click to inspect, search, and restore individual entries.'}
            </p>
          </div>
          <span className="flex items-center gap-1 text-xs font-semibold text-indigo-600 shrink-0">
            {listExpanded ? 'Collapse' : 'Expand list'}
            {listExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </span>
        </button>

        {listExpanded && (
          <div className="border-t border-slate-200 p-5 flex flex-col gap-4">
            {/* Search filter inside expanded list */}
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search excluded paths…"
                className="w-full pl-9 pr-8 py-2 rounded-lg border border-slate-300 bg-slate-50 text-slate-900 placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 [&::-webkit-search-cancel-button]:hidden"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X size={14} />
                </button>
              )}
            </div>

            {loadingList ? (
              <div className="flex items-center justify-center gap-2 text-slate-400 py-8 text-sm">
                <Loader2 size={16} className="animate-spin" />
                Loading…
              </div>
            ) : items.length === 0 ? (
              <p className="text-sm text-slate-500 text-center py-6">
                {searchQuery
                  ? `No excluded files match "${searchQuery}".`
                  : 'No excluded files — all corpus files are eligible for indexing.'}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={allOnPageSelected}
                      onChange={toggleAllOnPage}
                      className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    {allOnPageSelected ? 'Deselect page' : `Select page (${items.length})`}
                  </label>
                  {selectedIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => executeRestore({ mode: 'ids', ids: [...selectedIds] })}
                      disabled={restoring}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-indigo-600 text-white hover:bg-indigo-700 transition-colors font-medium disabled:opacity-50"
                    >
                      {restoring ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
                      Restore selected ({selectedIds.size})
                    </button>
                  )}
                </div>

                <div className="border border-slate-200 rounded-lg overflow-hidden">
                  {items.map((item, i) => {
                    const name = item.path.split('/').pop() ?? item.path
                    const dir = item.path.includes('/')
                      ? item.path.slice(0, item.path.lastIndexOf('/'))
                      : ''
                    const checked = selectedIds.has(item.id)
                    return (
                      <div
                        key={item.id}
                        className={`flex items-center gap-3 px-4 py-3 transition-colors ${
                          checked ? 'bg-indigo-50' : 'hover:bg-slate-50'
                        } ${i > 0 ? 'border-t border-slate-200' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleRow(item.id)}
                          className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 shrink-0 cursor-pointer"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="text-sm text-slate-800 font-medium truncate" title={item.path}>
                              {name}
                            </p>
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded font-semibold border ${
                                item.auto_added
                                  ? 'bg-amber-500/15 text-amber-500 border-amber-500/30'
                                  : 'bg-slate-100 text-slate-600 border-slate-200'
                              }`}
                            >
                              {item.auto_added
                                ? `Auto-blocked (${item.error_count} attempts)`
                                : 'Manual'}
                            </span>
                          </div>
                          {dir && <p className="text-xs text-slate-400 truncate">{dir}</p>}
                          {item.reason && (
                            <p className="text-xs text-red-500 truncate mt-0.5" title={item.reason}>
                              {item.reason}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => executeRestore({ mode: 'ids', ids: [item.id] })}
                          disabled={restoring}
                          className="shrink-0 flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-indigo-600 hover:border-indigo-600/40 transition-colors font-medium disabled:opacity-50"
                          title="Remove from exclusion list and re-index"
                        >
                          <RotateCcw size={12} />
                          Restore
                        </button>
                      </div>
                    )
                  })}
                </div>

                {/* Pagination */}
                {filteredTotal > limit && (
                  <div className="flex items-center justify-between pt-1">
                    <div className="text-xs text-slate-500 font-medium">
                      Showing <span className="font-semibold text-slate-700">{startIndex.toLocaleString()}</span> to{' '}
                      <span className="font-semibold text-slate-700">{endIndex.toLocaleString()}</span> of{' '}
                      <span className="font-semibold text-slate-700">{filteredTotal.toLocaleString()}</span>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        disabled={page <= 1}
                        className="flex items-center justify-center p-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 disabled:opacity-40 transition-colors"
                        title="Previous page"
                      >
                        <ChevronLeft size={16} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        disabled={page >= totalPages}
                        className="flex items-center justify-center p-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 disabled:opacity-40 transition-colors"
                        title="Next page"
                      >
                        <ChevronRight size={16} />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function AdminPage() {
  const queryClient = useQueryClient()
  const [activeTab, setActiveTab]   = useState<AdminTab>('maintenance')
  const [syncing, setSyncing]       = useState(false)
  const [syncDone, setSyncDone]     = useState(false)
  const [orphans, setOrphans]       = useState<OrphanDoc[] | null>(null)
  const [scanning, setScanning]     = useState(false)
  const [scanError, setScanError]   = useState<string | null>(null)
  const [selected, setSelected]     = useState<Set<number>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting]     = useState(false)
  const [deleted, setDeleted]       = useState<number | null>(null)
  const [retrying, setRetrying]     = useState(false)
  const [retryResult, setRetryResult] = useState<number | null>(null)
  const [resettingCache, setResettingCache] = useState(false)
  const [cacheResetResult, setCacheResetResult] = useState<number | null>(null)
  const [cacheResetError, setCacheResetError] = useState<string | null>(null)

  const { data: settings } = useQuery({
    queryKey: ['admin-settings'],
    queryFn: fetchAdminSettings,
  })

  const { data: exclusionsSummary } = useQuery({
    queryKey: ['admin-exclusions-summary'],
    queryFn: fetchExclusionsSummary,
  })

  const { data: cacheStats } = useQuery({
    queryKey: ['admin-cache-stats'],
    queryFn: fetchCacheStats,
  })

  async function handleResetCache() {
    setResettingCache(true)
    setCacheResetResult(null)
    setCacheResetError(null)
    try {
      const res = await resetSearchCache()
      setCacheResetResult(res.cleared)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-cache-stats'] }),
        queryClient.invalidateQueries({ queryKey: ['search'] }),
      ])
      setTimeout(() => setCacheResetResult(null), 5000)
    } catch {
      setCacheResetError('Failed to reset search cache — please try again.')
    } finally {
      setResettingCache(false)
    }
  }

  async function handleRetryFailed() {
    setRetrying(true)
    setRetryResult(null)
    try {
      const result = await retryFailedJobs()
      setRetryResult(result.retried)
      setTimeout(() => setRetryResult(null), 5000)
    } catch {
      // Fail silently or fallback
    } finally {
      setRetrying(false)
    }
  }

  async function handleSync() {
    setSyncing(true)
    setSyncDone(false)
    try {
      await triggerScan()
      setSyncDone(true)
      setTimeout(() => setSyncDone(false), 4000)
    } finally {
      setSyncing(false)
    }
  }

  async function handleScan() {
    setScanning(true)
    setScanError(null)
    setOrphans(null)
    setSelected(new Set())
    setConfirming(false)
    setDeleted(null)
    try {
      const result = await fetchOrphans()
      setOrphans(result.orphans)
    } catch {
      setScanError('Scan failed — check that the corpus is mounted and try again.')
    } finally {
      setScanning(false)
    }
  }

  function toggleAll() {
    if (!orphans) return
    if (selected.size === orphans.length) {
      setSelected(new Set())
    } else {
      setSelected(new Set(orphans.map(o => o.id)))
    }
  }

  function toggle(id: number) {
    setSelected(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  async function handleConfirmed() {
    setDeleting(true)
    try {
      const result = await purgeOrphans([...selected])
      setDeleted(result.deleted)
      setOrphans(prev => prev?.filter(o => !selected.has(o.id)) ?? null)
      setSelected(new Set())
      setConfirming(false)
    } catch {
      setScanError('Delete failed — please try again.')
      setConfirming(false)
    } finally {
      setDeleting(false)
    }
  }

  const allSelected = !!orphans && orphans.length > 0 && selected.size === orphans.length

  return (
    <div className="flex flex-col gap-6 max-w-3xl">
      <div>
        <h1 className="text-lg font-semibold text-slate-800">Admin</h1>
        <p className="text-sm text-slate-400 mt-0.5">Catalog maintenance, exclusion blocklist, and cleanup tools.</p>
      </div>

      {/* Admin section tabs */}
      <div className="flex border-b border-slate-200 gap-1">
        <button
          type="button"
          onClick={() => setActiveTab('maintenance')}
          className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
            activeTab === 'maintenance'
              ? 'border-indigo-600 text-indigo-600 font-semibold'
              : 'border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300'
          }`}
        >
          <Wrench size={14} />
          Maintenance
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('exclusions')}
          className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
            activeTab === 'exclusions'
              ? 'border-indigo-600 text-indigo-600 font-semibold'
              : 'border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300'
          }`}
        >
          <Ban size={14} />
          Exclusion list
          {exclusionsSummary && exclusionsSummary.total > 0 && (
            <span className="text-xs px-1.5 py-0.5 rounded-full bg-red-500/15 text-red-500 border border-red-500/30 font-semibold">
              {exclusionsSummary.total.toLocaleString()}
            </span>
          )}
        </button>
      </div>

      {activeTab === 'exclusions' ? (
        <ExclusionListTab />
      ) : (
        <div className="flex flex-col gap-6">
          {/* Preserve catalog status banner */}
          {settings && (
            <div className={`flex items-start gap-3 rounded-xl border p-4 ${
              settings.preserve_catalog
                ? 'bg-emerald-500/10 border-emerald-500/30'
                : 'bg-amber-500/10 border-amber-500/30'
            }`}>
              {settings.preserve_catalog
                ? <ShieldCheck size={18} className="text-emerald-500 shrink-0 mt-0.5" />
                : <ShieldOff   size={18} className="text-amber-500 shrink-0 mt-0.5" />
              }
              <div>
                <p className={`text-sm font-semibold ${settings.preserve_catalog ? 'text-emerald-500' : 'text-amber-500'}`}>
                  {settings.preserve_catalog
                    ? 'Preserve catalog is ON'
                    : 'Preserve catalog is OFF'}
                </p>
                <p className="text-xs mt-0.5 text-slate-600">
                  {settings.preserve_catalog
                    ? 'The scanner never removes documents automatically, even if source files are deleted or the NAS goes offline. Use the tool below to manually clean up orphaned entries.'
                    : 'The scanner will automatically remove documents from the index after they have been absent for the configured MISS_THRESHOLD scans. Set PRESERVE_CATALOG=true in .env to disable this.'}
                </p>
              </div>
            </div>
          )}

          {/* Force sync */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
            <div className="px-5 py-4 flex items-center justify-between gap-4">
              <div>
                <p className="font-semibold text-slate-800 text-sm flex items-center gap-2">
                  <ScanSearch size={15} className="text-slate-400" />
                  Force sync
                </p>
                <p className="text-xs text-slate-400 mt-0.5">
                  Trigger an immediate corpus scan without waiting for the next scheduled interval.
                </p>
              </div>
              <button
                type="button"
                onClick={handleSync}
                disabled={syncing}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm bg-indigo-600 text-white hover:bg-indigo-700 transition-colors font-medium disabled:opacity-50 shrink-0"
              >
                {syncing
                  ? <Loader2 size={14} className="animate-spin" />
                  : <RefreshCw size={14} />}
                {syncing ? 'Triggering…' : 'Sync now'}
              </button>
            </div>
            {syncDone && (
              <div className="px-5 pb-4">
                <p className="text-xs text-emerald-500 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
                  Scan triggered — the scanner will pick up new and changed files within seconds.
                </p>
              </div>
            )}
          </div>

          {/* Retry failed jobs */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
            <div className="px-5 py-4 flex items-center justify-between gap-4">
              <div>
                <p className="font-semibold text-slate-800 text-sm flex items-center gap-2">
                  <RefreshCw size={15} className="text-slate-400" />
                  Retry failed jobs
                </p>
                <p className="text-xs text-slate-400 mt-0.5">
                  Re-queue all documents currently in the &apos;error&apos; state to retry text extraction and OCR.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRetryFailed}
                disabled={retrying}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm bg-slate-800 text-white hover:bg-slate-700 transition-colors font-medium disabled:opacity-50 shrink-0"
              >
                {retrying
                  ? <Loader2 size={14} className="animate-spin" />
                  : <RefreshCw size={14} />}
                {retrying ? 'Retrying…' : 'Retry failed'}
              </button>
            </div>
            {retryResult !== null && (
              <div className="px-5 pb-4">
                <p className="text-xs text-emerald-500 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
                  Re-queued {retryResult} failed job{retryResult !== 1 ? 's' : ''} successfully.
                </p>
              </div>
            )}
          </div>

          {/* Search cache */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
            <div className="px-5 py-4 flex items-center justify-between gap-4">
              <div>
                <p className="font-semibold text-slate-800 text-sm flex items-center gap-2">
                  <DatabaseZap size={15} className="text-slate-400" />
                  Search cache
                  {cacheStats && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 font-medium">
                      {cacheStats.entries.toLocaleString()} cached ·{' '}
                      {cacheStats.ttl_days === 0
                        ? 'Persistent'
                        : `TTL ${cacheStats.ttl_days}d`}
                    </span>
                  )}
                </p>
                <p className="text-xs text-slate-400 mt-0.5">
                  Clear all cached search responses in Redis. Cache also resets automatically when files are indexed, edited, or purged.
                </p>
              </div>
              <button
                type="button"
                onClick={handleResetCache}
                disabled={resettingCache}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm bg-slate-800 text-white hover:bg-slate-700 transition-colors font-medium disabled:opacity-50 shrink-0"
              >
                {resettingCache
                  ? <Loader2 size={14} className="animate-spin" />
                  : <Trash2 size={14} />}
                {resettingCache ? 'Clearing…' : 'Reset cache'}
              </button>
            </div>
            {cacheResetError && (
              <div className="px-5 pb-4">
                <p className="text-xs text-red-500 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
                  {cacheResetError}
                </p>
              </div>
            )}
            {cacheResetResult !== null && (
              <div className="px-5 pb-4">
                <p className="text-xs text-emerald-500 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
                  Cleared {cacheResetResult.toLocaleString()} cached search entr{cacheResetResult === 1 ? 'y' : 'ies'}.
                </p>
              </div>
            )}
          </div>

          {/* Orphan cleaner */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
            <div className="px-5 py-4 border-b border-slate-200">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-slate-800 text-sm flex items-center gap-2">
                    <FileX size={15} className="text-slate-400" />
                    Orphaned files
                  </p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Files present in the search index but no longer found on disk.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleScan}
                  disabled={scanning}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm bg-slate-800 text-white hover:bg-slate-700 transition-colors font-medium disabled:opacity-50 shrink-0"
                >
                  {scanning
                    ? <Loader2 size={14} className="animate-spin" />
                    : <RefreshCw size={14} />}
                  {scanning ? 'Checking…' : orphans !== null ? 'Re-check' : 'Check for orphans'}
                </button>
              </div>
            </div>

            <div className="p-5 flex flex-col gap-4">
              {scanError && (
                <div className="rounded-lg bg-red-500/10 border border-red-500/30 px-4 py-3 text-sm text-red-500">
                  {scanError}
                </div>
              )}

              {deleted !== null && (
                <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-4 py-3 text-sm text-emerald-500 font-medium">
                  Deleted {deleted} document{deleted !== 1 ? 's' : ''} from the index.
                </div>
              )}

              {orphans === null && !scanning && (
                <p className="text-sm text-slate-400 text-center py-6">
                  Click <strong>Check for orphans</strong> to check for orphaned catalog entries.
                </p>
              )}

              {orphans !== null && orphans.length === 0 && (
                <p className="text-sm text-slate-500 text-center py-6 flex flex-col items-center gap-2">
                  <ShieldCheck size={24} className="text-emerald-500" />
                  No orphaned files — everything in the index exists on disk.
                </p>
              )}

              {orphans !== null && orphans.length > 0 && (
                <>
                  {/* Select-all header */}
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={toggleAll}
                        className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      {allSelected ? 'Deselect all' : `Select all (${orphans.length})`}
                    </label>
                    {selected.size > 0 && !confirming && (
                      <button
                        type="button"
                        onClick={() => setConfirming(true)}
                        disabled={deleting}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm bg-red-600 text-white hover:bg-red-700 transition-colors font-medium disabled:opacity-50"
                      >
                        <Trash2 size={13} />
                        Delete selected ({selected.size})
                      </button>
                    )}
                  </div>

                  {/* Confirm flow */}
                  {confirming && (
                    <ConfirmDelete
                      count={selected.size}
                      onConfirmed={handleConfirmed}
                      onCancel={() => setConfirming(false)}
                    />
                  )}

                  {/* File list */}
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    {orphans.map((doc, i) => {
                      const name = doc.path.split('/').pop() ?? doc.path
                      const dir  = doc.path.includes('/')
                        ? doc.path.slice(0, doc.path.lastIndexOf('/'))
                        : ''
                      return (
                        <label
                          key={doc.id}
                          className={`flex items-center gap-3 px-4 py-3 cursor-pointer select-none transition-colors ${
                            selected.has(doc.id) ? 'bg-red-500/10' : 'hover:bg-slate-50'
                          } ${i > 0 ? 'border-t border-slate-200' : ''}`}
                        >
                          <input
                            type="checkbox"
                            checked={selected.has(doc.id)}
                            onChange={() => toggle(doc.id)}
                            className="w-4 h-4 rounded border-slate-300 text-red-600 focus:ring-red-500 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-sm text-slate-800 font-medium truncate">{name}</p>
                            {dir && (
                              <p className="text-xs text-slate-400 truncate">{dir}</p>
                            )}
                          </div>
                          <div className="shrink-0 flex items-center gap-3 text-xs text-slate-400">
                            {doc.extraction_count > 0 && (
                              <span>{doc.extraction_count} page{doc.extraction_count !== 1 ? 's' : ''} extracted</span>
                            )}
                            <span className={`px-1.5 py-0.5 rounded font-medium ${
                              doc.status === 'done'  ? 'bg-emerald-500/15 text-emerald-500' :
                              doc.status === 'error' ? 'bg-red-500/15 text-red-500' :
                              'bg-slate-100 text-slate-600'
                            }`}>{doc.status}</span>
                          </div>
                        </label>
                      )
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
