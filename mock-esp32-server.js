const { WebSocketServer } = require('ws');

const DEFAULT_THRESHOLDS = {
  fanOn: 40,
  fanOff: 38,
  fire: 45,
  gas: 40,
  temperatureWarning: 35,
  gasWarning: 30,
};

function createInitialState() {
  return {
    thresholds: { ...DEFAULT_THRESHOLDS },
    mode: 'AUTO',
    manualFanRequest: false,
    fanOn: false,
    emergency: false,
    emergencyReason: 'SAFE',
    temperature: 24,
    humidity: 50,
    gasLevel: 0,
    gasRaw: 0,
    redLed: false,
  };
}

function isValidConfiguration(thresholds) {
  return thresholds
    && Number.isFinite(thresholds.fanOn)
    && Number.isFinite(thresholds.fanOff)
    && Number.isFinite(thresholds.fire)
    && Number.isFinite(thresholds.gas)
    && Number.isFinite(thresholds.temperatureWarning)
    && Number.isFinite(thresholds.gasWarning)
    && thresholds.fanOff >= 0
    && thresholds.fanOn > thresholds.fanOff
    && thresholds.fanOn <= 80
    && thresholds.fire > thresholds.fanOn
    && thresholds.fire <= 50
    && thresholds.gas >= 0
    && thresholds.gas <= 100
    && thresholds.temperatureWarning >= 0
    && thresholds.temperatureWarning <= thresholds.fire
    && thresholds.gasWarning >= 0
    && thresholds.gasWarning <= thresholds.gas;
}

function shouldFanRun(temperature, mode, thresholds, previousFanOn, manualFanRequest) {
  if (mode === 'MANUAL') return manualFanRequest;
  if (!Number.isFinite(temperature)) return false;
  if (temperature >= thresholds.fanOn) return true;
  if (temperature <= thresholds.fanOff) return false;
  return previousFanOn;
}

function updateSensorState(state, readings) {
  state.temperature = readings.temperature;
  state.humidity = readings.humidity;
  state.gasRaw = readings.gasRaw;
  state.gasLevel = readings.gasLevel;

  if (!Number.isFinite(state.temperature) || !Number.isFinite(state.humidity)) {
    state.emergency = true;
    state.emergencyReason = 'SENSOR FAULT';
  } else if (state.temperature >= state.thresholds.fire) {
    state.emergency = true;
    state.emergencyReason = 'FIRE ALARM';
  } else if (state.gasLevel >= state.thresholds.gas) {
    state.emergency = true;
    state.emergencyReason = 'GAS LEAK';
  }

  state.fanOn = state.emergency
    ? false
    : shouldFanRun(state.temperature, state.mode, state.thresholds, state.fanOn, state.manualFanRequest);
  return state;
}

function applyCommand(state, command) {
  if (!command || typeof command !== 'object' || Array.isArray(command)) {
    return { accepted: false, message: 'Invalid JSON command' };
  }

  if (command.resetEmergency === true) {
    if (!Number.isFinite(state.temperature) || !Number.isFinite(state.humidity)) {
      return { accepted: false, message: 'Reset denied: DHT11 reading is unavailable' };
    }
    if (state.temperature >= state.thresholds.fire) {
      return { accepted: false, message: 'Reset denied: temperature is at or above the fire threshold' };
    }
    if (state.gasLevel >= state.thresholds.gas) {
      return { accepted: false, message: 'Reset denied: gas level is at or above the emergency threshold' };
    }
    state.emergency = false;
    state.emergencyReason = 'SAFE';
    updateSensorState(state, state);
    return { accepted: true, message: 'Emergency reset accepted' };
  }

  const thresholdFields = {
    fanOn: 'fanOnThreshold',
    fanOff: 'fanOffThreshold',
    fire: 'fireAlarmThreshold',
    gas: 'gasEmergencyThreshold',
    temperatureWarning: 'temperatureWarningThreshold',
    gasWarning: 'gasWarningThreshold',
  };
  const nextThresholds = { ...state.thresholds };
  let hasThresholdUpdate = false;
  for (const [key, field] of Object.entries(thresholdFields)) {
    if (Object.prototype.hasOwnProperty.call(command, field)) {
      nextThresholds[key] = command[field];
      hasThresholdUpdate = true;
    }
  }
  if (hasThresholdUpdate && !isValidConfiguration(nextThresholds)) {
      return { accepted: false, message: 'Invalid threshold configuration' };
  }

  let nextMode = state.mode;
  if (Object.prototype.hasOwnProperty.call(command, 'mode')) {
    if (command.mode !== 'auto' && command.mode !== 'manual') {
      return { accepted: false, message: 'Mode must be auto or manual' };
    }
    nextMode = command.mode.toUpperCase();
  }
  if (typeof command.autoMode === 'boolean') nextMode = command.autoMode ? 'AUTO' : 'MANUAL';

  let nextManualRequest = state.manualFanRequest;
  if (Object.prototype.hasOwnProperty.call(command, 'fanCommand')) {
    if (typeof command.fanCommand !== 'boolean' || nextMode !== 'MANUAL' || state.emergency) {
      return { accepted: false, message: 'Manual fan command rejected in current state' };
    }
    nextManualRequest = command.fanCommand;
  }

  if (hasThresholdUpdate) state.thresholds = nextThresholds;
  state.mode = nextMode;
  state.manualFanRequest = nextManualRequest;
  updateSensorState(state, state);
  return { accepted: true, message: hasThresholdUpdate ? 'Thresholds applied' : 'Command applied' };
}

function createTelemetry(state, result = { accepted: true }) {
  const systemStatus = state.emergency
    ? state.emergencyReason
    : state.fanOn ? 'FAN ON' : 'SAFE';

  return {
    temperature: Number.isFinite(state.temperature) ? state.temperature : null,
    humidity: Number.isFinite(state.humidity) ? state.humidity : null,
    gas: state.gasLevel,
    gasRaw: state.gasRaw,
    mode: state.mode.toLowerCase(),
    autoMode: state.mode === 'AUTO',
    fan: state.fanOn,
    manualFanCommand: state.manualFanRequest,
    relay1Fan: state.fanOn,
    relay2Cutoff: state.emergency,
    redLed: state.redLed,
    greenLed: !state.emergency,
    emergency: state.emergency,
    emergencyReason: state.emergency ? state.emergencyReason : 'SAFE',
    status: systemStatus,
    fanOnThreshold: state.thresholds.fanOn,
    fanOffThreshold: state.thresholds.fanOff,
    fireAlarmThreshold: state.thresholds.fire,
    gasEmergencyThreshold: state.thresholds.gas,
    temperatureWarningThreshold: state.thresholds.temperatureWarning,
    gasWarningThreshold: state.thresholds.gasWarning,
    commandAccepted: result.accepted,
    ...(result.message ? { message: result.message } : {}),
  };
}

function parseCommand(rawMessage) {
  try {
    return JSON.parse(String(rawMessage));
  } catch (error) {
    return null;
  }
}

let server;
let sample = 0;
let lastBlinkAt = Date.now();
const state = createInitialState();

function nextReading() {
  sample += 1;
  const temperature = Number((24 + Math.sin(sample / 3) * 3).toFixed(1));
  const gasLevel = Number((24 + Math.sin(sample / 2) * 9).toFixed(1));
  return {
    temperature,
    humidity: Number((48 + Math.cos(sample / 4) * 8).toFixed(1)),
    gasLevel,
    gasRaw: Math.round((gasLevel / 100) * 4095),
  };
}

function broadcast(result = { accepted: true }) {
  if (!server) return;
  const payload = JSON.stringify(createTelemetry(state, result));
  server.clients.forEach((client) => {
    if (client.readyState === 1) client.send(payload);
  });
}

function startServer() {
  if (server) return server;

  server = new WebSocketServer({ port: 82 });
  server.on('connection', (socket) => {
    socket.send(JSON.stringify(createTelemetry(state)));
    socket.on('message', (message) => {
      const command = parseCommand(message.toString());
      const result = command
        ? applyCommand(state, command)
        : { accepted: false, message: 'Invalid JSON command' };
      broadcast(result);
    });
  });

  setInterval(() => updateSensorState(state, nextReading()), 2000);
  setInterval(() => {
    if (state.emergency && Date.now() - lastBlinkAt >= 300) {
      state.redLed = !state.redLed;
      lastBlinkAt = Date.now();
    } else if (!state.emergency) {
      state.redLed = false;
    }
  }, 50);
  setInterval(() => broadcast(), 1000);
  console.log('Mock ESP32 WebSocket server running on ws://localhost:82');
  return server;
}

if (require.main === module) startServer();

module.exports = {
  DEFAULT_THRESHOLDS,
  applyCommand,
  createInitialState,
  createTelemetry,
  isValidConfiguration,
  parseCommand,
  shouldFanRun,
  startServer,
  updateSensorState,
};