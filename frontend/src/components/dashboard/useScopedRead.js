import { useCallback, useEffect, useRef, useState } from 'react';
/** Preserve the successful payload and its full scope atomically while a new request is pending. */
export default function useScopedRead(
  key,
  scope,
  load,
  enabled = true,
  owner = '',
) {
  const [snapshot, setSnapshot] = useState(null),
    [status, setStatus] = useState({ loading: enabled, error: null }),
    [revision, setRevision] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  useEffect(() => {
    if (!enabled) {
      setStatus({ loading: false, error: null });
      return undefined;
    }
    let alive = true;
    const requestedScope = scopeRef.current,
      loader = loadRef.current;
    setStatus({ loading: true, error: null });
    Promise.resolve()
      .then(() => loader())
      .then((response) => {
        if (!alive) return;
        if (response?.code !== 0) throw response;
        setSnapshot({ key, scope: requestedScope, data: response.data, owner });
        setStatus({ loading: false, error: null });
      })
      .catch((error) => {
        if (alive)
          setStatus({
            loading: false,
            error: error?.message || '读取失败，请重试',
          });
      });
    return () => {
      alive = false;
    };
  }, [key, revision, enabled, owner]);
  const retry = useCallback(() => setRevision((n) => n + 1), []);
  return {
    snapshot: enabled && snapshot?.owner === owner ? snapshot : null,
    ...status,
    retry,
  };
}
