import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { useSession } from './Session.jsx';

const ChatContext = createContext(null);
export const useChat = () => useContext(ChatContext);

// One inbox poll shared by the header and Messages page. Responses from an
// earlier session are discarded, so switching accounts never shows old chats.
export function ChatProvider({ children }) {
  const { user } = useSession();
  const [state, setState] = useState({ owner: null, items: [], unread_count: 0, loading: false, error: null });
  const loadRef = useRef(async () => {});
  const refresh = useCallback(() => loadRef.current(), []);

  useEffect(() => {
    let disposed = false;
    let pending = null;
    if (!user) {
      loadRef.current = async () => {};
      return;
    }
    setState({ owner: user.id, items: [], unread_count: 0, loading: true, error: null });
    const load = () => {
      if (disposed || document.visibilityState === 'hidden') return Promise.resolve();
      if (pending) return pending;
      pending = api('/conversations').then(
        (data) => { if (!disposed) setState({ ...data, owner: user.id, loading: false, error: null }); },
        (error) => { if (!disposed) setState((s) => ({ ...s, loading: false, error })); },
      ).finally(() => { pending = null; });
      return pending;
    };
    loadRef.current = load;
    load();
    const timer = setInterval(load, 5000);
    document.addEventListener('visibilitychange', load);
    window.addEventListener('focus', load);
    return () => {
      disposed = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
      window.removeEventListener('focus', load);
    };
  }, [user?.id]);

  const current = state.owner === user?.id ? state : { items: [], unread_count: 0, loading: !!user, error: null };
  const value = useMemo(() => ({ ...current, refresh }), [current, refresh]);
  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}
