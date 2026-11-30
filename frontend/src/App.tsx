import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { isTokenValid, verifyAuth } from './api/client'
import Layout from './components/Layout'
import LoginPage from './pages/LoginPage'
import BrowsePage from './pages/BrowsePage'
import SearchPage from './pages/SearchPage'
import StatusPage from './pages/StatusPage'
import AdminPage from './pages/AdminPage'
import TextEditorPage from './pages/TextEditorPage'

function RequireAuth() {
  const token = localStorage.getItem('token')
  const validLocally = isTokenValid(token)

  if (!validLocally && token) {
    localStorage.removeItem('token')
  }

  const { isLoading, isError } = useQuery({
    queryKey: ['auth-verify', token],
    queryFn: verifyAuth,
    enabled: validLocally,
    retry: false,
    staleTime: 60_000,
  })

  if (!validLocally) {
    return <Navigate to="/login" replace />
  }

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-400">
        <Loader2 size={22} className="animate-spin text-indigo-600" />
      </div>
    )
  }

  if (isError) {
    localStorage.removeItem('token')
    return <Navigate to="/login" replace />
  }

  return <Outlet />
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<RequireAuth />}>
          <Route element={<Layout />}>
            <Route index element={<SearchPage />} />
            <Route path="browse" element={<BrowsePage />} />
            <Route path="status" element={<StatusPage />} />
            <Route path="docs/:docId/text" element={<TextEditorPage />} />
            <Route path="admin" element={<AdminPage />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}
