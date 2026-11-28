import { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { logout } from '../auth';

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

export function Layout({ children, email }: { children: ReactNode; email?: string }) {
  return (
    <div className="min-h-screen bg-slate-100 flex">
      <aside className="w-56 bg-emerald-900 text-emerald-50 flex flex-col">
        <div className="px-4 py-5 border-b border-emerald-800">
          <div className="text-xl font-bold">🐆 Yagu</div>
          <div className="text-xs text-emerald-300">Admin do Grupo Escoteiro</div>
        </div>
        <nav className="flex-1 p-2 space-y-1">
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
        <div className="p-3 border-t border-emerald-800 text-xs">
          <div className="truncate text-emerald-300">{email}</div>
          <button onClick={logout} className="mt-1 text-emerald-200 hover:text-white underline">
            Sair
          </button>
        </div>
      </aside>
      <main className="flex-1 p-6 overflow-auto">{children}</main>
    </div>
  );
}
