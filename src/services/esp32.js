const DEFAULT_WS_URL = 'ws://10.253.227.207:82';
const CONNECTION_TIMEOUT_MS = 5000;
const RECONNECT_DELAY_MS = 1500;

let wsUrl = DEFAULT_WS_URL;

export function setWsUrl(url) {
  wsUrl = url;
}

export function getWsUrl() {
  return wsUrl;
}

export function getDefaultWsUrl() {
  return DEFAULT_WS_URL;
}

export function sendEsp32Command(socket, command) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    return false;
  }

  socket.send(typeof command === 'string' ? command : JSON.stringify(command));
  return true;
}

function normalizeWsUrl(url) {
  const trimmedUrl = String(url || '').trim();

  if (!trimmedUrl) {
    return DEFAULT_WS_URL;
  }

  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(trimmedUrl)) {
    return `ws://${trimmedUrl.includes(':') ? trimmedUrl : `${trimmedUrl}:82`}`;
  }

  return trimmedUrl;
}

export function connectToEsp32({ onData, onStatus, onError } = {}) {
  if (typeof WebSocket === 'undefined') {
    const message = 'WebSocket is not available in this browser.';
    onError?.(message);
    onStatus?.('WebSocket unsupported');
    return null;
  }

  let activeSocket = null;
  let connectionTimer = null;
  let reconnectTimer = null;
  let shouldReconnect = true;
  const listeners = new Map();

  const connection = {
    get readyState() {
      return activeSocket?.readyState ?? WebSocket.CLOSED;
    },
    send(data) {
      if (activeSocket?.readyState === WebSocket.OPEN) activeSocket.send(data);
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    close() {
      shouldReconnect = false;
      clearTimeout(connectionTimer);
      clearTimeout(reconnectTimer);
      activeSocket?.close();
    },
  };

  const emit = (type, event) => {
    listeners.get(type)?.forEach((listener) => listener(event));
  };

  const connect = () => {
    if (!shouldReconnect) return;
    onStatus?.('Connecting to ESP32...');
    const socket = new WebSocket(normalizeWsUrl(wsUrl));
    activeSocket = socket;
    connectionTimer = setTimeout(() => {
      if (socket.readyState === WebSocket.CONNECTING) socket.close();
    }, CONNECTION_TIMEOUT_MS);

    socket.onopen = () => {
      clearTimeout(connectionTimer);
      connectionTimer = null;
      onStatus?.('Connected to ESP32');
      emit('open', { type: 'open' });
    };

    socket.onmessage = (event) => {
      try {
        const payload = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        onData?.(payload);
      } catch (error) {
        onError?.('Received invalid ESP32 payload.');
      }
    };

    socket.onerror = () => {
      clearTimeout(connectionTimer);
      connectionTimer = null;
      onError?.('Unable to connect to the ESP32 WebSocket server.');
      onStatus?.('Connection failed');
    };

    socket.onclose = () => {
      clearTimeout(connectionTimer);
      connectionTimer = null;
      onStatus?.('Disconnected from ESP32');
      if (shouldReconnect) {
        onStatus?.('Reconnecting to ESP32...');
        reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
      }
    };
  };

  connect();
  return connection;
}
