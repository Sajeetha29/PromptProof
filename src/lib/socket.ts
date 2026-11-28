import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { useAppStore } from '../store/useAppStore';

/**
 * One Socket.IO connection per auth token, shared by every component.
 * The server puts the socket in rooms based on the token: org:<id> for evaluators,
 * platform for platform admins, public for anonymous visitors.
 */
let socket: Socket | null = null;
let socketToken: string | null = null;

export function getSocket(token: string | null): Socket {
  if (socket && socketToken === token) return socket;
  socket?.disconnect();
  socketToken = token;
  socket = io({
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    auth: token ? { token } : {},
    reconnectionDelayMax: 10_000,
  });
  return socket;
}

export function disconnectSocket(): void {
  socket?.disconnect();
  socket = null;
  socketToken = null;
}

/** Subscribe to a server event for the lifetime of the component. The handler can change freely. */
export function useSocketEvent<T = unknown>(event: string, handler: (payload: T) => void): void {
  const token = useAppStore((s) => s.token);
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    const s = getSocket(token);
    const listener = (payload: T) => handlerRef.current(payload);
    s.on(event, listener);
    return () => {
      s.off(event, listener);
    };
  }, [event, token]);
}

/** True while the shared socket is connected; drives the "Live" indicator. */
export function useSocketConnected(): boolean {
  const token = useAppStore((s) => s.token);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const s = getSocket(token);
    const on = () => setConnected(true);
    const off = () => setConnected(false);
    setConnected(s.connected);
    s.on('connect', on);
    s.on('disconnect', off);
    return () => {
      s.off('connect', on);
      s.off('disconnect', off);
    };
  }, [token]);
  return connected;
}

/** Debounce bursts of realtime events into a single refresh. */
export function useDebouncedCallback(fn: () => void, delayMs = 400): () => void {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => fnRef.current(), delayMs);
  };
}
