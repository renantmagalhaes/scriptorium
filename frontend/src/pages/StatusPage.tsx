import { type ReactNode, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  Loader2,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  Zap,
} from 'lucide-react'
import { excludeDocuments, fetchStatus } from '../api/client'
import type { DocStatus, JobEntry, StatusCount } from '../api/client'

const STATUS_ORDER: DocStatus[] = ['done', 'pending', 'processing', 'error']

const STATUS_META: Record<
  DocStatus,
  {
    label: string
    activeCard: string
    inactiveCard: string
    badge: string
    icon: ReactNode
  }
> = {
  done: {
    label: 'Done',
    activeCard: 'border-emerald-500 bg-emerald-500/10 text-emerald-500 ring-2 ring-emerald-500/30',
    inactiveCard: 'border-slate-200 bg-white text-slate-500 opacity-65 hover:opacity-100 hover:border-emerald-500/40',
    badge: 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30',
    icon: <CheckCircle2 size={20} />,
  },
  pending: {
    label: 'Pending',
    activeCard: 'border-amber-500 bg-amber-500/10 text-amber-500 ring-2 ring-amber-500/30',
    inactiveCard: 'border-slate-200 bg-white text-slate-500 opacity-65 hover:opacity-100 hover:border-amber-500/40',
    badge: 'bg-amber-500/15 text-amber-500 border-amber-500/30',
    icon: <Clock size={20} />,
  },
  processing: {
    label: 'Processing',
    activeCard: 'border-blue-500 bg-blue-500/10 text-blue-500 ring-2 ring-blue-500/30',
    inactiveCard: 'border-slate-200 bg-white text-slate-500 opacity-65 hover:opacity-100 hover:border-blue-500/40',
    badge: 'bg-blue-500/15 text-blue-500 border-blue-500/30',
    icon: <Zap size={20} />,
  },
  error: {
    label: 'Error',
    activeCard: 'border-red-500 bg-red-500/10 text-red-500 ring-2 ring-red-500/30',
    inactiveCard: 'border-slate-200 bg-white text-slate-500 opacity-65 hover:opacity-100 hover:border-red-500/40',
    badge: 'bg-red-500/15 text-red-500 border-red-500/30',
    icon: <AlertCircle size={20} />,
  },
}

function StatusToggleCard({
  count,
  active,
  onToggle,
}: {
  count: StatusCount
  active: boolean
  onToggle: () => void
}) {
  const status = count.status as DocStatus
  const meta = STATUS_META[status] ?? {
    label: count.status,
    activeCard: 'border-indigo-600 bg-indigo-50 text-indigo-600 ring-2 ring-indigo-600/30',
    inactiveCard: 'border-slate-200 bg-white text-slate-500 opacity-65 hover:opacity-100',
    badge: 'bg-slate-100 text-slate-600 border-slate-200',
    icon: <FileText size={20} />,
  }

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={active}
      className={`rounded-xl border p-4 sm:p-5 flex items-center justify-between gap-3 text-left transition-all cursor-pointer ${
        active ? meta.activeCard : meta.inactiveCard
      }`}
    >
      <div className="flex items-center gap-3.5 min-w-0">
        <div className="shrink-0 opacity-90">{meta.icon}</div>
        <div className="min-w-0">
          <p className="text-2xl font-bold leading-tight">{count.count.toLocaleString()}</p>
          <p className="text-sm font-medium opacity-85">{meta.label}</p>
        </div>
      </div>
      <span
        className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border shrink-0 ${
          active ? 'border-current opacity-90' : 'border-slate-300 opacity-60'
        }`}
      >
        {active ? 'Shown' : 'Hidden'}
      </span>
    </button>
  )
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export default function StatusPage() {
  const queryClient = useQueryClient()
  const [page, setPage] = useState(1)
  const [activeStatuses, setActiveStatuses] = useState<DocStatus[]>(['error', 'pending', 'processing'])
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  const [excluding, setExcluding] = useState(false)
  const [excludeBanner, setExcludeBanner] = useState<string | null>(null)
  const [excludeError, setExcludeError] = useState<string | null>(null)
  const limit = 50

  const sortedStatuses = STATUS_ORDER.filter((s) => activeStatuses.includes(s))

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['status', sortedStatuses.join(','), page],
    queryFn: () => fetchStatus(sortedStatuses, page, limit),
    placeholderData: (prev) => prev,
    refetchInterval: 15_000,
  })

  function toggleStatus(status: DocStatus) {
    setActiveStatuses((prev) =>
      prev.includes(status) ? prev.filter((s) => s !== status) : [...prev, status],
    )
    setPage(1)
    setSelectedIds(new Set())
  }

  function showAllStatuses() {
    setActiveStatuses([...STATUS_ORDER])
    setPage(1)
    setSelectedIds(new Set())
  }

  function clearStatuses() {
    setActiveStatuses([])
    setPage(1)
    setSelectedIds(new Set())
  }

  const jobs: JobEntry[] = data?.jobs ?? []
  const excludableJobs = jobs.filter((j) => j.status !== 'done')
  const allExcludableOnPageSelected =
    excludableJobs.length > 0 && excludableJobs.every((j) => selectedIds.has(j.id))

  function toggleRow(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAllExcludableOnPage() {
    if (allExcludableOnPageSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        excludableJobs.forEach((j) => next.delete(j.id))
        return next
      })
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        excludableJobs.forEach((j) => next.add(j.id))
        return next
      })
    }
  }

  async function handleExclude(params: { ids?: number[]; exclude_all_errors?: boolean }) {
    setExcluding(true)
    setExcludeBanner(null)
    setExcludeError(null)
    try {
      const res = await excludeDocuments(params)
      setSelectedIds(new Set())
      setPage(1)
      setExcludeBanner(
        `Added ${res.excluded} file${res.excluded !== 1 ? 's' : ''} to the exclusion list.`,
      )
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['status'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-exclusions-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-exclusions'] }),
        queryClient.invalidateQueries({ queryKey: ['browse'] }),
      ])
    } catch {
      setExcludeError('Failed to add files to exclusion list — please try again.')
    } finally {
      setExcluding(false)
    }
  }

  const totalFiltered = data?.total_filtered ?? 0
  const totalPages = Math.max(1, Math.ceil(totalFiltered / limit))
  const startIndex = totalFiltered > 0 ? (page - 1) * limit + 1 : 0
  const endIndex = Math.min(page * limit, totalFiltered)

  return (
    <div className="flex flex-col gap-6">
      {/* ── Header ───────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Ingestion status</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Refreshes every 15 seconds · Click status cards below to filter jobs
          </p>
        </div>
        <div className="flex items-center gap-2">
          {data && data.total_excluded > 0 && (
            <Link
              to="/admin"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 bg-white text-slate-600 hover:text-indigo-600 hover:border-indigo-600/40 transition-colors"
            >
              <ShieldAlert size={14} />
              {data.total_excluded} excluded
            </Link>
          )}
          <button
            type="button"
            onClick={() => refetch()}
            disabled={isFetching}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-50 transition-colors"
          >
            <RefreshCw size={14} className={isFetching ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      {isLoading && (
        <div className="flex items-center gap-2 text-slate-500">
          <Loader2 size={18} className="animate-spin" />
          Loading…
        </div>
      )}

      {isError && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-4 text-sm text-red-500">
          Failed to load status — please try again.
        </div>
      )}

      {data && (
        <>
          {/* ── Totals ────────────────────────────────────────────────── */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-2xl font-bold text-slate-800">
                {data.total_documents.toLocaleString()}
              </p>
              <p className="text-sm text-slate-500 mt-0.5">Total documents</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-2xl font-bold text-slate-800">
                {data.total_extractions.toLocaleString()}
              </p>
              <p className="text-sm text-slate-500 mt-0.5">Total extractions</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5 col-span-2 sm:col-span-1">
              <p className="text-2xl font-bold text-slate-800">
                {data.total_excluded.toLocaleString()}
              </p>
              <p className="text-sm text-slate-500 mt-0.5">
                Excluded files{' '}
                <Link to="/admin" className="text-indigo-600 hover:underline text-xs ml-1">
                  Manage
                </Link>
              </p>
            </div>
          </div>

          {/* ── Per-status filter toggles ─────────────────────────────── */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {data.counts.map((c) => {
              const s = c.status as DocStatus
              return (
                <StatusToggleCard
                  key={c.status}
                  count={c}
                  active={activeStatuses.includes(s)}
                  onToggle={() => toggleStatus(s)}
                />
              )
            })}
          </div>

          {/* ── Feedback banners ──────────────────────────────────────── */}
          {excludeBanner && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-emerald-500 bg-emerald-500/10 border border-emerald-500/30 rounded-xl px-4 py-3">
              <span>{excludeBanner}</span>
              <Link to="/admin" className="font-semibold underline hover:opacity-80">
                View / revert in Admin
              </Link>
            </div>
          )}

          {excludeError && (
            <div className="text-sm text-red-500 bg-red-500/10 border border-red-500/30 rounded-xl px-4 py-3">
              {excludeError}
            </div>
          )}

          {/* ── Jobs Toolbar & Table ──────────────────────────────────── */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 flex-wrap">
                <h2 className="text-base font-semibold text-slate-800">
                  Jobs{' '}
                  {totalFiltered > 0 && (
                    <span className="text-slate-500 font-normal text-sm">
                      ({startIndex}–{endIndex} of {totalFiltered.toLocaleString()})
                    </span>
                  )}
                </h2>
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={showAllStatuses}
                    className="px-2 py-1 rounded border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors"
                  >
                    Show all
                  </button>
                  <button
                    type="button"
                    onClick={clearStatuses}
                    className="px-2 py-1 rounded border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors"
                  >
                    Hide all
                  </button>
                </div>
              </div>

              {/* Error exclusion buttons */}
              <div className="flex items-center gap-2 flex-wrap">
                {selectedIds.size > 0 && (
                  <button
                    type="button"
                    onClick={() => handleExclude({ ids: [...selectedIds] })}
                    disabled={excluding}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 transition-colors"
                  >
                    {excluding ? <Loader2 size={13} className="animate-spin" /> : <Ban size={13} />}
                    Exclude selected ({selectedIds.size})
                  </button>
                )}
                {data.total_errors > 0 && (
                  <button
                    type="button"
                    onClick={() => handleExclude({ exclude_all_errors: true })}
                    disabled={excluding}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 transition-colors"
                    title="Add all files currently in error state to the exclusion list"
                  >
                    {excluding ? <Loader2 size={13} className="animate-spin" /> : <Ban size={13} />}
                    Exclude all error files ({data.total_errors})
                  </button>
                )}
              </div>
            </div>

            {sortedStatuses.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-500">
                No status filters selected — click any status card above (Done, Pending, Processing, or Error) to view jobs.
              </div>
            ) : jobs.length === 0 ? (
              <div className="flex items-center justify-between gap-2 text-sm text-slate-500 bg-white border border-slate-200 rounded-xl px-4 py-6">
                <span>
                  No jobs in {sortedStatuses.map((s) => STATUS_META[s].label).join(', ')}.
                </span>
                {!activeStatuses.includes('done') && (
                  <button
                    type="button"
                    onClick={() => toggleStatus('done')}
                    className="text-xs font-semibold text-indigo-600 hover:underline"
                  >
                    Show Done jobs
                  </button>
                )}
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200">
                      <tr>
                        <th className="w-10 px-3 py-2.5 text-center">
                          {excludableJobs.length > 0 && (
                            <input
                              type="checkbox"
                              checked={allExcludableOnPageSelected}
                              onChange={toggleAllExcludableOnPage}
                              title="Select all non-done files on this page"
                              className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                            />
                          )}
                        </th>
                        <th className="text-left px-3 py-2.5 font-medium text-slate-600">Status</th>
                        <th className="text-left px-4 py-2.5 font-medium text-slate-600">Path</th>
                        <th className="text-left px-4 py-2.5 font-medium text-slate-600">Details / Error</th>
                        <th className="text-left px-4 py-2.5 font-medium text-slate-600 whitespace-nowrap">
                          Updated
                        </th>
                        <th className="text-right px-4 py-2.5 font-medium text-slate-600">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {jobs.map((job) => {
                        const meta = STATUS_META[job.status] ?? STATUS_META.pending
                        const isErr = job.status === 'error'
                        const isExcludable = job.status !== 'done'
                        const isChecked = selectedIds.has(job.id)
                        return (
                          <tr
                            key={job.id}
                            className={`transition-colors ${
                              isChecked
                                ? 'bg-red-500/10'
                                : isErr
                                ? 'hover:bg-red-500/5'
                                : 'hover:bg-slate-100/50'
                            }`}
                          >
                            <td className="px-3 py-3 text-center">
                              {isExcludable ? (
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => toggleRow(job.id)}
                                  className="w-4 h-4 rounded border-slate-300 text-red-600 focus:ring-red-500 cursor-pointer"
                                />
                              ) : null}
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold border ${meta.badge}`}
                              >
                                {meta.label}
                              </span>
                            </td>
                            <td
                              className="px-4 py-3 font-mono text-xs text-slate-700 max-w-[260px] truncate"
                              title={job.path}
                            >
                              {job.path}
                            </td>
                            <td className="px-4 py-3 max-w-[360px]">
                              <div className="flex items-center gap-2 min-w-0">
                                {job.error_count > 0 && (
                                  <span
                                    className="shrink-0 text-[11px] font-mono px-1.5 py-0.5 rounded bg-red-500/15 text-red-500 border border-red-500/30"
                                    title={`Failed ${job.error_count} of ${data.max_attempts} automatic attempts before blocklisting`}
                                  >
                                    {job.error_count}/{data.max_attempts}
                                  </span>
                                )}
                                <span
                                  className={`truncate ${
                                    isErr ? 'text-red-500' : 'text-slate-400'
                                  }`}
                                  title={job.error_detail ?? ''}
                                >
                                  {job.error_detail ?? (job.status === 'done' ? 'Indexed' : '—')}
                                </span>
                              </div>
                            </td>
                            <td className="px-4 py-3 text-slate-400 whitespace-nowrap text-xs">
                              {formatDate(job.updated_at)}
                            </td>
                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              {isExcludable ? (
                                <button
                                  type="button"
                                  onClick={() => handleExclude({ ids: [job.id] })}
                                  disabled={excluding}
                                  className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border border-red-500/30 text-red-500 hover:bg-red-500/10 disabled:opacity-50 transition-colors"
                                  title="Add this file to the exclusion list"
                                >
                                  <Ban size={12} />
                                  Exclude
                                </button>
                              ) : (
                                <Link
                                  to={`/docs/${job.id}/text`}
                                  className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border border-slate-200 bg-white text-slate-600 hover:text-indigo-600 hover:border-indigo-600/40 transition-colors"
                                  title="View / edit extracted text"
                                >
                                  <ScrollText size={12} />
                                  Text
                                </Link>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Pagination Controls Footer */}
                {totalFiltered > limit && (
                  <div className="px-4 py-3 flex items-center justify-between border-t border-slate-200 bg-slate-50">
                    <div className="text-xs text-slate-500 font-medium">
                      Showing <span className="font-semibold text-slate-700">{startIndex}</span> to{' '}
                      <span className="font-semibold text-slate-700">{endIndex}</span> of{' '}
                      <span className="font-semibold text-slate-700">
                        {totalFiltered.toLocaleString()}
                      </span>{' '}
                      jobs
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
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
