import { useEffect, useState } from 'react';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import { auth } from './firebase';

export interface AuthState {
  user: User | null;
  isAdmin: boolean;
  loading: boolean;
}

/** Hook de autenticação: Google sign-in + verificação do custom claim `admin`. */
export function useAuth(): AuthState {
  const [state, setState] = useState<AuthState>({ user: null, isAdmin: false, loading: true });

  useEffect(() => {
    return onAuthStateChanged(auth, async (user) => {
      if (!user) {
        setState({ user: null, isAdmin: false, loading: false });
        return;
      }
      const token = await user.getIdTokenResult();
      setState({ user, isAdmin: token.claims.admin === true, loading: false });
    });
  }, []);

  return state;
}

export async function loginGoogle(): Promise<void> {
  await signInWithPopup(auth, new GoogleAuthProvider());
}

export async function logout(): Promise<void> {
  await signOut(auth);
}
