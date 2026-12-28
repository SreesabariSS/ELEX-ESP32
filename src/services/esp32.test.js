import { connectToEsp32 } from './esp32';

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;

  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.sent = [];
    FakeWebSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.({ type: 'open' });
  }

  send(value) {
    this.sent.push(value);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ type: 'close' });
  }
}

FakeWebSocket.instances = [];

beforeEach(() => {
  jest.useFakeTimers();
  FakeWebSocket.instances = [];
  global.WebSocket = FakeWebSocket;
});

afterEach(() => {
  jest.useRealTimers();
});

test('reconnects after close and sends through the replacement socket', () => {
  const statuses = [];
  const connection = connectToEsp32({ onStatus: (status) => statuses.push(status) });
  const firstSocket = FakeWebSocket.instances[0];
  firstSocket.open();
  firstSocket.close();

  jest.advanceTimersByTime(1500);
  const replacementSocket = FakeWebSocket.instances[1];
  expect(replacementSocket).toBeDefined();
  replacementSocket.open();

  expect(connection.readyState).toBe(FakeWebSocket.OPEN);
  connection.send('{"type":"mode","mode":"AUTO"}');
  expect(replacementSocket.sent).toEqual(['{"type":"mode","mode":"AUTO"}']);
  expect(statuses).toContain('Reconnecting to ESP32...');

  connection.close();
});
