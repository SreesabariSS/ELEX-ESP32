import { act, fireEvent, render, screen } from '@testing-library/react';
import App from './App';
import { connectToEsp32, sendEsp32Command } from './services/esp32';

jest.mock('./services/esp32', () => ({
  connectToEsp32: jest.fn(() => ({
    readyState: 1,
    addEventListener: jest.fn(),
    close: jest.fn(),
  })),
  getDefaultWsUrl: jest.fn(() => 'ws://localhost:82'),
  sendEsp32Command: jest.fn(() => true),
  setWsUrl: jest.fn(),
}));

beforeEach(() => {
  window.localStorage.removeItem('esp32FanPreference');
  window.localStorage.removeItem('esp32Thresholds');
  connectToEsp32.mockImplementation(() => ({
    readyState: 1,
    addEventListener: jest.fn(),
    close: jest.fn(),
  }));
  sendEsp32Command.mockImplementation(() => true);
  sendEsp32Command.mockClear();
});

test('renders the ESP32 dashboard shell', () => {
  render(<App />);

  expect(screen.getByText(/ESP32 Sensor Dashboard/i)).toBeInTheDocument();
  expect(
    screen.getByText((content, element) => element?.classList.contains('sensor-label') && content === 'Temperature')
  ).toBeInTheDocument();
  expect(
    screen.getByText((content, element) => element?.classList.contains('sensor-label') && content === 'Humidity')
  ).toBeInTheDocument();
  expect(
    screen.getByText((content, element) => element?.classList.contains('sensor-label') && content === 'Relative gas level (MQ-4)')
  ).toBeInTheDocument();
});

test('provides sliders for every adjustable threshold', () => {
  render(<App />);

  [
    'Fire alarm temperature slider',
    'Fan ON temperature slider',
    'Humidity chart guide slider',
    'Temperature warning level slider',
    'Gas warning level slider',
    'Gas emergency level slider',
  ].forEach((label) => {
    expect(screen.getByLabelText(label)).toHaveAttribute('type', 'range');
  });
  expect(screen.getByText(
    'Uses live ESP32 temperature: fan turns ON at or above this value and turns OFF 2°C lower. Safety alarms can override fan control.'
  )).toBeInTheDocument();
  expect(screen.getByText('Reference line on the chart only; it does not trigger an alert.')).toBeInTheDocument();
  expect(screen.queryByLabelText('Fan ON threshold slider')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Fan OFF threshold slider')).not.toBeInTheDocument();
  expect(screen.getByText(/automatic 2°C hysteresis/)).toBeInTheDocument();
});

test('sends JSON mode and manual fan commands', () => {
  render(<App />);
  const { onStatus } = connectToEsp32.mock.calls[0][0];
  act(() => onStatus('Connected to ESP32'));
  sendEsp32Command.mockClear();

  const modeSelect = screen.getByLabelText('Fan control mode');
  fireEvent.change(modeSelect, { target: { value: 'manual' } });
  expect(sendEsp32Command.mock.calls.map(([, command]) => command)).toEqual([
    { mode: 'manual', autoMode: false },
  ]);

  sendEsp32Command.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Fan OFF' }));
  expect(sendEsp32Command.mock.calls.map(([, command]) => command)).toEqual([
    { fanCommand: true },
  ]);
  expect(screen.getByLabelText('Fan output OFF')).toBeInTheDocument();
  expect(screen.getByText('Relay 1 · Fan').nextElementSibling).toHaveTextContent('OFF');

  sendEsp32Command.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Fan ON' }));
  expect(sendEsp32Command.mock.calls.map(([, command]) => command)).toEqual([
    { fanCommand: false },
  ]);
  expect(screen.getByLabelText('Fan output ON')).toBeInTheDocument();
  expect(screen.getByText('Relay 1 · Fan').nextElementSibling).toHaveTextContent('ON');
});

test('sends a complete, independent threshold configuration as JSON', () => {
  render(<App />);
  sendEsp32Command.mockClear();

  fireEvent.change(screen.getByLabelText('Fire alarm temperature slider'), { target: { value: '50' } });

  expect(sendEsp32Command.mock.calls.map(([, command]) => command)).toEqual([
    {
      fanOnThreshold: 40,
      fanOffThreshold: 38,
      fireAlarmThreshold: 50,
      gasEmergencyThreshold: 40,
      temperatureWarningThreshold: 35,
      gasWarningThreshold: 30,
    },
  ]);
});

test('derives fan OFF threshold two degrees below the single editable fan threshold', () => {
  render(<App />);
  const { onStatus } = connectToEsp32.mock.calls[0][0];
  act(() => onStatus('Connected to ESP32'));
  sendEsp32Command.mockClear();

  fireEvent.change(screen.getByLabelText('Fan ON temperature slider'), { target: { value: '42' } });

  expect(sendEsp32Command.mock.calls.map(([, command]) => command)).toEqual([
    {
      fanOnThreshold: 42,
      fanOffThreshold: 40,
      fireAlarmThreshold: 45,
      gasEmergencyThreshold: 40,
      temperatureWarningThreshold: 35,
      gasWarningThreshold: 30,
    },
  ]);
});

test('rejects invalid fire threshold and disables manual output during emergency', () => {
  render(<App />);
  sendEsp32Command.mockClear();

  fireEvent.change(screen.getByLabelText('Fire alarm temperature'), { target: { value: '40' } });
  expect(sendEsp32Command).not.toHaveBeenCalled();
  expect(screen.getByText(/Invalid thresholds/)).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Fan control mode'), { target: { value: 'manual' } });
  const { onData } = connectToEsp32.mock.calls[0][0];
  act(() => onData({ emergency: true, emergencyReason: 'FIRE ALARM', status: 'FIRE ALARM', fanOn: false }));
  expect(screen.getByRole('button', { name: 'Fan ON' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Fan OFF' })).toBeDisabled();
  expect(screen.getAllByText('FIRE ALARM').length).toBeGreaterThan(0);
});

test('sends explicit emergency reset JSON and displays the device rejection reason', () => {
  render(<App />);
  const { onData } = connectToEsp32.mock.calls[0][0];
  act(() => onData({ emergency: true, emergencyReason: 'GAS LEAK', status: 'GAS LEAK', fanOn: false }));
  sendEsp32Command.mockClear();

  fireEvent.click(screen.getByRole('button', { name: 'Reset Emergency' }));
  expect(sendEsp32Command.mock.calls.map(([, command]) => command)).toEqual([{ resetEmergency: true }]);

  act(() => onData({
    emergency: true,
    emergencyReason: 'GAS LEAK',
    status: 'GAS LEAK',
    fanOn: false,
    commandAccepted: false,
    message: 'Reset denied: gas is unsafe',
  }));
  expect(screen.getByText('Reset denied: gas is unsafe')).toBeInTheDocument();
});

test('reflects confirmed sensor, threshold, relay, and emergency telemetry', () => {
  render(<App />);
  const { onData } = connectToEsp32.mock.calls[0][0];
  const telemetry = {
    temperature: 42,
    humidity: 52,
    gas: 30,
    gasRaw: 2457,
    mode: 'auto',
    autoMode: true,
    fan: true,
    manualFanCommand: false,
    relay1Fan: true,
    relay2Cutoff: false,
    redLed: false,
    greenLed: true,
    emergency: false,
    status: 'FAN ON',
    fanOnThreshold: 40,
    fanOffThreshold: 38,
    fireAlarmThreshold: 45,
    gasEmergencyThreshold: 40,
    temperatureWarningThreshold: 35,
    gasWarningThreshold: 30,
  };
  act(() => onData(telemetry));

  expect(screen.getByText('42.0°C')).toBeInTheDocument();
  expect(screen.getByText('52.0%')).toBeInTheDocument();
  expect(screen.getAllByText('30%').length).toBeGreaterThan(0);
  expect(screen.queryByText('Relay 2 · Cutoff')).not.toBeInTheDocument();
  expect(screen.getByText(/ADC 2457/)).toBeInTheDocument();
  expect(screen.getByLabelText('Fan output ON')).toBeInTheDocument();
  expect(screen.getByLabelText('Fire alarm temperature')).toHaveValue(45);

  act(() => onData({ ...telemetry, emergency: true, relay2Cutoff: true, emergencyReason: 'FIRE ALARM', status: 'FIRE ALARM' }));
  expect(screen.getByText('1')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reset Emergency' })).toBeEnabled();
});
