import { useEffect, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../firebase';
import { Card, PageTitle } from '../components/ui';

interface Stats {
  inscritosAtivos: number;
  interessadosNovos: number;
  mensalidades: { pagas: number; pendentes: number; atrasadas: number; valorEmAberto: number };
}

export function Dashboard() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [erro, setErro] = useState('');

  useEffect(() => {
    httpsCallable<void, Stats>(functions, 'dashboardStats')()
      .then((r) => setStats(r.data))
      .catch((e) => setErro(e.message));
  }, []);

  return (
    <div>
      <PageTitle>Dashboard</PageTitle>
      {erro && <div className="mb-4 rounded bg-red-50 p-3 text-sm text-red-700">{erro}</div>}
      {!stats && !erro && <div className="text-slate-500">Carregando…</div>}
      {stats && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Card title="Inscritos ativos" value={stats.inscritosAtivos} />
          <Card title="Interessados novos" value={stats.interessadosNovos} />
          <Card
            title="Mensalidades pagas"
            value={stats.mensalidades.pagas}
            hint={`${stats.mensalidades.pendentes} pendentes, ${stats.mensalidades.atrasadas} atrasadas`}
          />
          <Card
            title="Valor em aberto"
            value={`R$ ${stats.mensalidades.valorEmAberto.toFixed(2).replace('.', ',')}`}
          />
        </div>
      )}
    </div>
  );
}
