const {
  DEFAULT_THRESHOLDS,
  applyCommand,
  createInitialState,
  createTelemetry,
  parseCommand,
  updateSensorState,
} = require('../mock-esp32-server');

const reading = (temperature, gasLevel = 10) => ({
  temperature,
  humidity: 48,
  gasLevel,
  gasRaw: Math.round(gasLevel * 40.95),
});

describe('mock ESP32 safety behavior', () => {
  test('accepts the dashboard JSON command protocol and rejects malformed JSON', () => {
    expect(parseCommand('{"mode":"auto","autoMode":true}')).toEqual({ mode: 'auto', autoMode: true });
    expect(parseCommand('AUTO')).toBeNull();
  });

  test('uses 40/38 C automatic fan hysteresis', () => {
    const state = createInitialState();
    updateSensorState(state, reading(24));
    expect(state.fanOn).toBe(false);
    updateSensorState(state, reading(40));
    expect(state.fanOn).toBe(true);
    updateSensorState(state, reading(39));
    expect(state.fanOn).toBe(true);
    updateSensorState(state, reading(38));
    expect(state.fanOn).toBe(false);
  });

  test('manual mode follows commands but emergency always forces the fan off', () => {
    const state = createInitialState();
    applyCommand(state, { mode: 'manual', autoMode: false });
    expect(applyCommand(state, { fanCommand: true }).accepted).toBe(true);
    updateSensorState(state, reading(20));
    expect(state.fanOn).toBe(true);
    expect(applyCommand(state, { fanCommand: false }).accepted).toBe(true);
    expect(state.fanOn).toBe(false);
    applyCommand(state, { fanCommand: true });
    updateSensorState(state, reading(45));
    expect(state.fanOn).toBe(false);
    expect(applyCommand(state, { fanCommand: true }).accepted).toBe(false);
  });

  test('fire alarm latches cutoff and reports relay and status telemetry', () => {
    const state = createInitialState();
    updateSensorState(state, reading(45));
    updateSensorState(state, reading(24));
    const telemetry = createTelemetry(state);
    expect(telemetry).toMatchObject({ emergency: true, relay2Cutoff: true, status: 'FIRE ALARM' });
  });

  test('gas threshold and invalid temperature latch distinct emergencies', () => {
    const gasState = createInitialState();
    updateSensorState(gasState, reading(24, 40));
    expect(createTelemetry(gasState).status).toBe('GAS LEAK');

    const sensorState = createInitialState();
    updateSensorState(sensorState, reading(null));
    expect(createTelemetry(sensorState).status).toBe('SENSOR FAULT');
  });

  test('rejects reset while unsafe or unavailable and accepts it when safe', () => {
    const state = createInitialState();
    updateSensorState(state, reading(45));
    expect(applyCommand(state, { resetEmergency: true }).accepted).toBe(false);
    updateSensorState(state, reading(24));
    expect(state.emergency).toBe(true);
    expect(applyCommand(state, { resetEmergency: true }).accepted).toBe(true);
    expect(state.emergency).toBe(false);

    const fanRecoveryState = createInitialState();
    updateSensorState(fanRecoveryState, reading(45));
    updateSensorState(fanRecoveryState, reading(41));
    expect(applyCommand(fanRecoveryState, { resetEmergency: true }).accepted).toBe(true);
    expect(fanRecoveryState.fanOn).toBe(true);

    updateSensorState(state, reading(24, 40));
    expect(applyCommand(state, { resetEmergency: true })).toMatchObject({ accepted: false });
    updateSensorState(state, reading(24, 39));
    expect(applyCommand(state, { resetEmergency: true }).accepted).toBe(true);
    updateSensorState(state, { ...reading(24), humidity: null });
    expect(applyCommand(state, { resetEmergency: true })).toMatchObject({ accepted: false });
  });

  test('applies valid complete threshold sets atomically and returns confirmed values', () => {
    const state = createInitialState();
    const thresholds = { ...DEFAULT_THRESHOLDS, fanOn: 41, fanOff: 39 };
    expect(applyCommand(state, {
      fanOnThreshold: thresholds.fanOn,
      fanOffThreshold: thresholds.fanOff,
      fireAlarmThreshold: thresholds.fire,
      gasEmergencyThreshold: thresholds.gas,
      temperatureWarningThreshold: thresholds.temperatureWarning,
      gasWarningThreshold: thresholds.gasWarning,
    }).accepted).toBe(true);
    expect(createTelemetry(state).fanOnThreshold).toBe(41);

    const before = { ...state.thresholds };
    const invalid = { ...thresholds, fire: 40 };
    expect(applyCommand(state, {
      fanOnThreshold: invalid.fanOn,
      fanOffThreshold: invalid.fanOff,
      fireAlarmThreshold: invalid.fire,
      gasEmergencyThreshold: invalid.gas,
      temperatureWarningThreshold: invalid.temperatureWarning,
      gasWarningThreshold: invalid.gasWarning,
    }).accepted).toBe(false);
    expect(state.thresholds).toEqual(before);
  });

  test('continues local control through readings without any network dependency', () => {
    const state = createInitialState();
    updateSensorState(state, reading(40));
    expect(state.fanOn).toBe(true);
    expect(createTelemetry(state).gasRaw).toBeGreaterThan(0);
  });
});
