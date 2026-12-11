// Frontend-only partner + display-name store (localStorage).
// No backend/API support for partners exists, so this is a UI prototype: it is NOT enforced
// server-side and must not be relied on for data isolation.
import { useCallback, useEffect, useState } from 'react';

const KEY = 'adnexus.partnerStore.v1';
const EVENT = 'adnexus:partner-store';
const EMPTY = { partners: [], assignments: {}, names: {} };

function read() {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) || 'null');
    return {
      partners: Array.isArray(raw?.partners) ? raw.partners : [],
      assignments: raw?.assignments && typeof raw.assignments === 'object' ? raw.assignments : {},
      names: raw?.names && typeof raw.names === 'object' ? raw.names : {},
    };
  } catch (_) {
    return { ...EMPTY };
  }
}

function write(next) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch (_) { /* ignore quota / private mode */ }
  window.dispatchEvent(new Event(EVENT));
}

const userKey = (username) => String(username || '').trim().toLowerCase();

export function addPartner(name) {
  const clean = String(name || '').trim();
  if (!clean) return null;
  const store = read();
  const existing = store.partners.find((p) => p.name.toLowerCase() === clean.toLowerCase());
  if (existing) return existing;
  const partner = { id: `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, name: clean };
  write({ ...store, partners: [...store.partners, partner] });
  return partner;
}

/** Make sure every given partner name exists in the store (case-insensitive). */
export function syncPartnerNames(names) {
  const store = read();
  const have = new Set(store.partners.map((p) => p.name.toLowerCase()));
  const fresh = [];
  (names || []).forEach((n) => {
    const clean = String(n || '').trim();
    if (clean && !have.has(clean.toLowerCase())) {
      have.add(clean.toLowerCase());
      fresh.push({ id: `p_${clean.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`, name: clean });
    }
  });
  if (fresh.length) write({ ...store, partners: [...store.partners, ...fresh] });
}

export function renamePartner(id, name) {
  const clean = String(name || '').trim();
  if (!clean) return;
  const store = read();
  write({ ...store, partners: store.partners.map((p) => (p.id === id ? { ...p, name: clean } : p)) });
}

export function removePartner(id) {
  const store = read();
  const assignments = {};
  Object.entries(store.assignments).forEach(([k, ids]) => {
    assignments[k] = ids.filter((x) => x !== id);
  });
  write({ ...store, partners: store.partners.filter((p) => p.id !== id), assignments });
}

export function saveUserLocal(username, { partnerIds, name } = {}, previousUsername) {
  const store = read();
  const key = userKey(username);
  const assignments = { ...store.assignments };
  const names = { ...store.names };
  const prev = userKey(previousUsername);
  if (prev && prev !== key) {
    delete assignments[prev];
    delete names[prev];
  }
  if (Array.isArray(partnerIds)) assignments[key] = partnerIds;
  if (typeof name === 'string') {
    if (name.trim()) names[key] = name.trim(); else delete names[key];
  }
  write({ ...store, assignments, names });
}

export function usePartnerStore() {
  const [store, setStore] = useState(read);
  useEffect(() => {
    const sync = () => setStore(read());
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const partnerIdsFor = useCallback((username) => store.assignments[userKey(username)] || [], [store]);
  const nameFor = useCallback((username) => store.names[userKey(username)] || '', [store]);
  return { partners: store.partners, partnerIdsFor, nameFor };
}
