import { type FormEvent, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Loader2, SearchIcon, X } from 'lucide-react'
import { searchDocs } from '../api/client'
import FileViewerModal from '../components/FileViewerModal'
import ResultCard from '../components/ResultCard'

const LIMIT = 20

export default function SearchPage() {
  const [inputValue, setInputValue] = useState('')
  const [query, setQuery] = useState('')
  const [tooShort, setTooShort] = useState(false)
  const [page, setPage] = useState(1)
  const [viewerFile, setViewerFile] = useState<{ path: string; docId?: number } | null>(null)

  const { data, isLoading, isFetching, isError, refetch } = useQuery({
    queryKey: ['search', query, page],
    queryFn: ({ signal }) => searchDocs(query, page, LIMIT, signal),
    enabled: query.length >= 2,
    staleTime: 30_000,
  })

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const trimmed = inputValue.trim()
    if (!trimmed) {
      setTooShort(false)
      setQuery('')
      setPage(1)
      return
    }
    if (trimmed.length < 2) {
      setTooShort(true)
      return
    }
    setTooShort(false)
    if (trimmed === query && page === 1) {
      refetch()
    } else {
      setQuery(trimmed)
      setPage(1)
    }
  }

  function handleClear() {
    setInputValue('')
    setQuery('')
    setTooShort(false)
    setPage(1)
  }

  const totalPages = data ? Math.ceil(data.total / LIMIT) : 0

  return (
    <>
    <div className="flex flex-col gap-6">
      {/* ── Search bar ────────────────────────────────────────────────── */}
      <form onSubmit={handleSubmit} className="flex flex-col gap-1.5">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <SearchIcon
              size={18}
              className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
            />
            <input
              type="search"
              value={inputValue}
              onChange={(e) => {
                setInputValue(e.target.value)
                if (tooShort) setTooShort(false)
              }}
              placeholder="Search documents… (phrases, AND/OR, -exclusions, partial words)"
              className="w-full pl-11 pr-10 py-3 rounded-xl border border-slate-300 bg-white shadow-sm text-slate-900 placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition [&::-webkit-search-cancel-button]:hidden"
              autoFocus
            />
            {isFetching ? (
              <div className="absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none flex items-center justify-center">
                <Loader2 size={16} className="text-indigo-500 animate-spin" />
              </div>
            ) : inputValue ? (
              <button
                type="button"
                onClick={handleClear}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 transition-colors"
                title="Clear search"
              >
                <X size={16} />
              </button>
            ) : null}
          </div>
          <button
            type="submit"
            disabled={!inputValue.trim() || isFetching}
            className="flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-sm font-semibold shadow-sm transition-colors shrink-0"
          >
            <SearchIcon size={16} />
            <span className="hidden sm:inline">Search</span>
          </button>
        </div>
        {tooShort && (
          <p className="text-xs text-amber-500 px-1">
            Enter at least 2 characters to search.
          </p>
        )}
      </form>

      {/* ── Results ───────────────────────────────────────────────────── */}
      {!query && (
        <div className="text-center py-20 text-slate-400 select-none">
          <SearchIcon size={40} className="mx-auto mb-3 opacity-30" />
          <p className="text-base">Search across your documents</p>
          <p className="text-sm mt-1 opacity-75">Press Enter or click Search to run a query</p>
        </div>
      )}

      {query && isError && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-4 text-sm text-red-500">
          Search failed — please try again.
        </div>
      )}

      {query && data && data.results.length === 0 && !isLoading && (
        <div className="text-center py-16 text-slate-400 select-none">
          <p className="text-base">No results for &ldquo;{data.query}&rdquo;</p>
          <p className="text-sm mt-1 opacity-75">Try different keywords or check the Status page for indexing errors.</p>
        </div>
      )}

      {data && data.results.length > 0 && (
        <>
          {/* Result count */}
          <p className="text-sm text-slate-500">
            {data.total.toLocaleString()} result{data.total !== 1 ? 's' : ''} for{' '}
            <span className="font-medium text-slate-700">&ldquo;{data.query}&rdquo;</span>
          </p>

          {/* Cards */}
          <div className="flex flex-col gap-3">
            {data.results.map((r) => (
              <ResultCard key={r.doc_id} result={r} onOpen={(path, docId) => setViewerFile({ path, docId })} />
            ))}
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-sm border border-slate-300 bg-white disabled:opacity-40 hover:bg-slate-50 transition-colors"
              >
                <ChevronLeft size={14} />
                Previous
              </button>
              <span className="text-sm text-slate-500">
                Page {page} of {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-sm border border-slate-300 bg-white disabled:opacity-40 hover:bg-slate-50 transition-colors"
              >
                Next
                <ChevronRight size={14} />
              </button>
            </div>
          )}
        </>
      )}
    </div>

    <FileViewerModal path={viewerFile?.path ?? null} docId={viewerFile?.docId ?? null} onClose={() => setViewerFile(null)} />
</>
  )
}
