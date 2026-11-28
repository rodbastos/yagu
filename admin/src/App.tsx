import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth';
import { Layout } from './components/Layout';
import { Avisos } from './pages/Avisos';
import { Config } from './pages/Config';
import { Dashboard } from './pages/Dashboard';
import { Eventos } from './pages/Eventos';
import { Inscritos } from './pages/Inscritos';
import { Interessados } from './pages/Interessados';
import { Login } from './pages/Login';
import { Mensalidades } from './pages/Mensalidades';
import { Responsaveis } from './pages/Responsaveis';

export default function App() {
  const { user, isAdmin, loading } = useAuth();

  if (loading) {
    return <div className="flex min-h-screen items-center justify-center text-slate-500">Carregando…</div>;
  }
  if (!user || !isAdmin) {
    if (user && !isAdmin) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center gap-3 text-slate-600">
          <p>Usuário {user.email} sem permissão de admin.</p>
          <p className="text-sm">Peça para um administrador executar <code>scripts/set-admin.ts</code>.</p>
        </div>
      );
    }
    return <Login />;
  }

  return (
    <BrowserRouter>
      <Layout email={user.email ?? undefined}>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/inscritos" element={<Inscritos />} />
          <Route path="/responsaveis" element={<Responsaveis />} />
          <Route path="/mensalidades" element={<Mensalidades />} />
          <Route path="/eventos" element={<Eventos />} />
          <Route path="/interessados" element={<Interessados />} />
          <Route path="/avisos" element={<Avisos />} />
          <Route path="/config" element={<Config />} />
        </Routes>
      </Layout>
    </BrowserRouter>
  );
}
