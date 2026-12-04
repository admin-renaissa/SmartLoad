import { useAuthStore } from '../store/authStore.ts';

const apiRoot = ((import.meta.env.VITE_API_URL as string | undefined) || '').replace(/\/$/, '');

export const issaApiRoot = apiRoot;
export const issaBase = `${apiRoot}/renverse/issa-chat`;
export const issaHeaders = (): Record<string, string> => {
  const token = useAuthStore.getState().accessToken;
  return token ? { Authorization: `Bearer ${token}` } : {};
};
