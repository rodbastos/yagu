import { loginGoogle } from '../auth';
import { Logo } from '../components/Logo';

export function Login() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-emerald-950">
      <div className="w-80 rounded-xl bg-white p-8 text-center shadow-lg">
        <Logo size={56} className="mx-auto" />
        <h1 className="mt-2 text-xl font-bold text-slate-800">Yagu Admin</h1>
        <p className="mt-1 text-sm text-slate-500">
          Painel do Grupo Escoteiro — acesso restrito à chefia.
        </p>
        <button
          onClick={loginGoogle}
          className="mt-6 w-full rounded bg-emerald-700 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
        >
          Entrar com Google
        </button>
      </div>
    </div>
  );
}
