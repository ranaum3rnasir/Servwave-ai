import { useAuthStore } from '@/stores/auth.store';

export interface BeeAccessUser {
  organization_id?: string;
  is_admin?: boolean;
  org_is_demo?: boolean;
  org_is_bee_allowed?: boolean;
  org_features?: readonly string[];
  feature_overrides?: Record<string, unknown> | null;
}

/**
 * Temporary fallback for orgs listed in VITE_BEE_ALLOWED_ORG_IDS before the server
 * payload (`org_is_bee_allowed`) is present on every cached session.
 */
export function beeAllowedOrgIds(): string[] {
  const raw = (import.meta as any).env?.VITE_BEE_ALLOWED_ORG_IDS as string | undefined;
  if (raw && raw.trim()) {
    return raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  }
  return [];
}

/**
 * Single source of truth for Bee access across routes, the AI Center registry, and hooks.
 * Fails closed to false when unauthenticated or not allowed.
 */
export function isBeeAllowedUser(user: BeeAccessUser | null | undefined): boolean {
  if (!user) return false;
  if (user.org_is_demo === true) return true;
  if (user.org_is_bee_allowed === true) return true;
  if (user.org_features && user.org_features.includes('bee')) return true;
  if (user.feature_overrides?.bee === true) return true;

  // Temporary fallback for older sessions without server-provided org_is_bee_allowed
  const allowedIds = beeAllowedOrgIds();
  if (user.organization_id && allowedIds.includes(user.organization_id.toLowerCase())) {
    return true;
  }

  return false;
}

export function useIsBeeAllowed(): boolean {
  return useAuthStore((s) => isBeeAllowedUser(s.user));
}

/**
 * Who may manage Bee (activate, deactivate, configure): an Admin (`is_admin === true`),
 * never decided from `role`. Matches `requireBeeAdmin` on the server.
 */
export function isBeeAdminUser(user: { is_admin?: boolean } | null | undefined): boolean {
  return user?.is_admin === true;
}

export function useIsBeeAdmin(): boolean {
  return useAuthStore((s) => isBeeAdminUser(s.user));
}

/**
 * Clears retired browser-persisted Bee status/settings state so a reload never shows stale Active state.
 */
export function clearRetiredBeeStorage(): void {
  try {
    const raw = window.localStorage.getItem('servwave_bee_store');
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.state && typeof parsed.state === 'object') {
      if ('metrics' in parsed.state || 'settings' in parsed.state || 'setupDone' in parsed.state) {
        delete parsed.state.metrics;
        delete parsed.state.settings;
        delete parsed.state.setupDone;
        delete parsed.state.jobTypeWarranties;
        window.localStorage.setItem('servwave_bee_store', JSON.stringify(parsed));
      }
    }
  } catch {
    // Storage unavailable or malformed
  }
}
