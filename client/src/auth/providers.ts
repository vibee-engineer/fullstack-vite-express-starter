import { api } from '@/api/client';

/** Which sign-in methods this app's server has turned on. Today: whether "Continue with Google" is. */
export async function fetchProviders(): Promise<{ google: boolean }> {
  const res = await api.get<{ google: boolean }>('/auth/providers');
  return { google: res.data.google === true };
}
