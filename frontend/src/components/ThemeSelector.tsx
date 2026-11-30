import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Monitor, Moon, Sparkles, Sun } from 'lucide-react'

export type Theme = 'cyber' | 'dark' | 'light' | 'system'

function applyTheme(theme: Theme) {
  const html = document.documentElement
  html.classList.remove('theme-dark', 'theme-cyber')
  if (theme === 'dark') {
    html.classList.add('theme-dark')
  } else if (theme === 'cyber') {
    html.classList.add('theme-cyber')
  } else if (theme === 'system') {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      html.classList.add('theme-dark')
    }
  }
}

export default function ThemeSelector() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('theme') as Theme | null
    if (saved === 'cyber' || saved === 'dark' || saved === 'light' || saved === 'system') {
      return saved
    }
    return 'cyber'
  })
  const [isOpen, setIsOpen] = useState(false)
  const dropdownRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    applyTheme(theme)
    localStorage.setItem('theme', theme)

    if (theme !== 'system' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => applyTheme('system')
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [theme])

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const themes: { value: Theme; label: string; shortLabel: string; icon: React.ReactNode }[] = [
    { value: 'cyber',  label: 'Cyber',         shortLabel: 'Cyber',  icon: <Sparkles size={14} className="text-cyan-400" /> },
    { value: 'dark',   label: 'Dark',          shortLabel: 'Dark',   icon: <Moon size={14} className="text-slate-400" /> },
    { value: 'light',  label: 'Light',         shortLabel: 'Light',  icon: <Sun size={14} className="text-amber-500" /> },
    { value: 'system', label: 'Follow system', shortLabel: 'System', icon: <Monitor size={14} className="text-indigo-500" /> },
  ]

  const currentTheme = themes.find((t) => t.value === theme) || themes[0]

  return (
    <div className="relative font-sans" ref={dropdownRef}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900 border border-slate-200 transition-colors bg-white font-medium shadow-sm"
        aria-haspopup="true"
        aria-expanded={isOpen}
      >
        {currentTheme.icon}
        <span className="hidden sm:inline text-xs font-semibold">{currentTheme.shortLabel}</span>
        <ChevronDown size={12} className={`transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div className="absolute right-0 mt-1 w-40 rounded-lg border border-slate-200 bg-white shadow-lg z-30 py-1 origin-top-right transition-all">
          {themes.map((t) => (
            <button
              type="button"
              key={t.value}
              onClick={() => {
                setTheme(t.value)
                setIsOpen(false)
              }}
              className={`w-full flex items-center gap-2 px-3 py-2 text-left text-sm transition-colors ${
                theme === t.value
                  ? 'bg-indigo-50 text-indigo-700 font-semibold'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              {t.icon}
              <span className="text-xs font-medium">{t.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
