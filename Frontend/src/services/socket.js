import { io } from 'socket.io-client'

let socket = null
let socketToken = null

export function connectSocket(token) {
  const socketUrl =
    import.meta.env.VITE_SOCKET_URL ||
    (import.meta.env.DEV ? "http://localhost:5000" : "");
  if (!socketUrl) {
    console.error("VITE_SOCKET_URL must be configured for the Chat frontend");
    return null;
  }
  if (socket?.connected && socketToken === token) return socket
  if (socket) {
    // Token may have changed — tear down the old connection first.
    socket.disconnect()
    socket = null
  }
  socketToken = token

  socket = io(socketUrl, {
    autoConnect: true,
    auth: { token },
    // Automatic reconnection so dropped connections recover on their own.
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 20000,
    // Prefer WebSocket, fall back to polling if WS is blocked (e.g. some proxies).
    transports: ['websocket', 'polling'],
  })

  socket.on('connect_error', (err) => {
    console.error('Socket connection error:', err.message)
    // If the server explicitly rejects authentication (wrong secret, expired
    // token, or deactivated account), stop retrying — polling fallback in
    // chat.js will take over for auth errors; deactivated accounts should
    // fall back to the society login page.
    if (
      err.message === 'Authentication required' ||
      err.message === 'Invalid token' ||
      err.message === 'Account has been deactivated'
    ) {
      console.warn('Socket auth failed — real-time disabled; falling back to polling')
      socket.io.opts.reconnection = false
    }
  })

  // The server emits `account_deactivated` to the user's own socket room when
  // Society Management removes them. Reload the page so the society system's
  // own auth guard can redirect them out cleanly.
  socket.on('account_deactivated', () => {
    console.warn('Account deactivated — reloading')
    socket.io.opts.reconnection = false
    socket.disconnect()
    window.location.reload()
  })

  return socket
}

export function disconnectSocket() {
  if (socket) {
    socket.disconnect()
    socket = null
    socketToken = null
  }
}

export default function getSocket() {
  return socket
}
