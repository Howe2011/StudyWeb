import { auth } from '../firebase';

export async function buildApiHeaders(
  baseHeaders: Record<string, string> = {}
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...baseHeaders };
  try {
    const user = auth.currentUser;
    if (user) {
      const token = await user.getIdToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }
  } catch {
    // Offline or auth unavailable; continue without token for guest-capable routes
  }
  return headers;
}
