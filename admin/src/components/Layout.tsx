import { ReactNode, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { logout } from '../auth';
import { Logo } from './Logo';

const nav = [
  { to: '/', label: 'Dashboard' },
  { to: '/inscritos', label: 'Inscritos' },
  { to: '/responsaveis', label: 'Responsáveis' },
  { to: '/mensalidades', label: 'Mensalidades' },
  { to: '/eventos', label: 'Eventos' },
  { to: '/interessados', label: 'Interessados' },
  { to: '/avisos', label: 'Avisos' },
  { to: '/config', label: 'Configurações' },
];

const iconProps = {
  width: 22,
  height: 22,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
};

const HamburgerIcon = () => (
  <svg {...iconProps}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </svg>
);

const CloseIcon = () => (
  <svg {...iconProps}>
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);

const ChevronLeftIcon = () => (
  <svg {...iconProps}>
    <path d="M15 6l-6 6 6 6" />
  </svg>
);

export function Layout({ children, email }: { children: ReactNode; email?: string }) {
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  return (
    <div className="min-h-screen bg-slate-100 md:flex">
      <header className="sticky top-0 z-20 flex items-center gap-3 bg-emerald-900 px-4 py-3 text-emerald-50 md:hidden">
        <button
          onClick={() => setOpen(true)}
          aria-label="Abrir menu"
          className="rounded p-1 hover:bg-emerald-800"
        >
          <HamburgerIcon />
        </button>
        <Logo size={26} />
        <span className="font-bold">Yagu</span>
      </header>

      {open && (
        <div
          className="fixed inset-0 z-30 bg-black/50 md:hidden"
          onClick={() => setOpen(false)}
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-56 flex-col bg-emerald-900 text-emerald-50 transition-all duration-200 md:static ${
          open ? 'translate-x-0' : '-translate-x-full md:translate-x-0'
        } ${collapsed ? 'md:-ml-56' : ''}`}
      >
        <div className="flex items-center justify-between border-b border-emerald-800 px-4 py-5">
          <div className="flex items-center gap-2">
            <Logo size={28} />
            <div>
              <div className="text-lg font-bold leading-tight">Yagu</div>
              <div className="text-xs text-emerald-300">Admin do Grupo Escoteiro</div>
            </div>
          </div>
          <button
            onClick={() => setOpen(false)}
            aria-label="Fechar menu"
            className="rounded p-1 text-emerald-200 hover:bg-emerald-800 hover:text-white md:hidden"
          >
            <CloseIcon />
          </button>
          <button
            onClick={() => setCollapsed(true)}
            aria-label="Recolher menu"
            className="hidden rounded p-1 text-emerald-200 hover:bg-emerald-800 hover:text-white md:block"
          >
            <ChevronLeftIcon />
          </button>
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto p-2" onClick={() => setOpen(false)}>
          {nav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                `block rounded px-3 py-2 text-sm ${
                  isActive ? 'bg-emerald-700 font-semibold' : 'hover:bg-emerald-800'
                }`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-emerald-800 p-3 text-xs">
          <div className="truncate text-emerald-300">{email}</div>
          <button onClick={logout} className="mt-1 text-emerald-200 hover:text-white underline">
            Sair
          </button>
        </div>
      </aside>

      {collapsed && (
        <button
          onClick={() => setCollapsed(false)}
          aria-label="Expandir menu"
          className="fixed left-3 top-3 z-20 hidden rounded bg-emerald-900 p-2 text-emerald-50 shadow hover:bg-emerald-800 md:block"
        >
          <HamburgerIcon />
        </button>
      )}

      <main className="flex-1 overflow-auto p-4 md:p-6">{children}</main>
    </div>
  );
}
