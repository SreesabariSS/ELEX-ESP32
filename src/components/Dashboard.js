import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { connectToEsp32, getDefaultWsUrl, sendEsp32Command, setWsUrl } from '../services/esp32';

const DEFAULT_READINGS = {
  temperature: null,
  humidity: null,
  gas: null,
};

const DEFAULT_THRESHOLDS = {
  temperature: 45,
  humidity: 70,
  gas: 40,
  temperatureWarning: 35,
  gasWarning: 30,
};

const WARNING_THRESHOLDS = {
  temperature: 35,
  gas: 40,
};

const DEFAULT_FAN_PREFERENCE = {
  mode: 'auto',
  fanOn: 40,
  fanOff: 38,
  manualFanOn: false,
};
const FAN_HYSTERESIS_C = 2;

const CHART_LENGTH = 16;
const CHART_WIDTH = 620;
const CHART_HEIGHT = 180;
const PADDING = 18;

function readSensorValue(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function getStatusLevel(value, warningThreshold, dangerThreshold) {
  if (!Number.isFinite(value)) {
    return 0;
  }

  if (value > dangerThreshold) {
    return 2;
  }

  if (value > warningThreshold) {
    return 1;
  }

  return 0;
}

function isValidConfiguration(thresholds, fanPreference) {
  return Number.isFinite(fanPreference.fanOn)
    && Number.isFinite(fanPreference.fanOff)
    && fanPreference.fanOff >= 0
    && fanPreference.fanOn > fanPreference.fanOff
    && fanPreference.fanOn <= 80
    && Number.isFinite(thresholds.temperature)
    && thresholds.temperature > fanPreference.fanOn
    && thresholds.temperature <= 50
    && Number.isFinite(thresholds.humidity)
    && thresholds.humidity >= 0
    && thresholds.humidity <= 100
    && Number.isFinite(thresholds.gas)
    && thresholds.gas >= 0
    && thresholds.gas <= 100
    && Number.isFinite(thresholds.temperatureWarning)
    && thresholds.temperatureWarning >= 0
    && thresholds.temperatureWarning <= thresholds.temperature
    && Number.isFinite(thresholds.gasWarning)
    && thresholds.gasWarning >= 0
    && thresholds.gasWarning <= thresholds.gas;
}

function ThresholdControl({ id, label, helpText, min, max, step, value, unit, onChange }) {
  const handleChange = (event) => onChange(event.target.value);

  return (
    <div className="threshold-row">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="number" min={min} max={max} step={step} value={value} onChange={handleChange} />
      <output htmlFor={id}>{unit}</output>
      <input
        id={`${id}Range`}
        className="threshold-slider"
        type="range"
        aria-label={`${label} slider`}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={handleChange}
      />
      <small className="threshold-help">{helpText}</small>
    </div>
  );
}

function buildLinePath(values, min, max) {
  const validValues = values.filter((value) => Number.isFinite(value));

  if (!validValues.length) {
    return '';
  }

  const safeMin = Number.isFinite(min) ? min : Math.min(...validValues);
  const safeMax = Number.isFinite(max) ? max : Math.max(...validValues);
  const range = safeMax - safeMin || 1;

  return validValues
    .map((value, index) => {
      const x = PADDING + (index * (CHART_WIDTH - PADDING * 2)) / Math.max(values.length - 1, 1);
      const y = CHART_HEIGHT - PADDING - ((value - safeMin) / range) * (CHART_HEIGHT - PADDING * 2);
      return `${index === 0 ? 'M' : 'L'} ${x} ${y}`;
    })
    .join(' ');
}

function buildThresholdPath(threshold, min, max) {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? max : threshold * 2;
  const range = safeMax - safeMin || 1;
  const y = CHART_HEIGHT - PADDING - ((threshold - safeMin) / range) * (CHART_HEIGHT - PADDING * 2);

  return `M ${PADDING} ${y} L ${CHART_WIDTH - PADDING} ${y}`;
}

function Dashboard() {
  const storedWsUrl = window.localStorage.getItem('esp32WsUrl');
  const initialWsUrl = process.env.REACT_APP_ESP32_WS_URL
    || (storedWsUrl?.replace(/:81$/, ':82'))
    || getDefaultWsUrl();
  const initialThresholds = (() => {
    const storedThresholds = window.localStorage.getItem('esp32Thresholds');

    if (!storedThresholds) {
      return DEFAULT_THRESHOLDS;
    }

    try {
      const parsed = JSON.parse(storedThresholds);
      return {
        temperature: Number.isFinite(Number(parsed.temperature ?? parsed.temperatureDanger)) ? Number(parsed.temperature ?? parsed.temperatureDanger) : DEFAULT_THRESHOLDS.temperature,
        humidity: Number.isFinite(Number(parsed.humidity)) ? Number(parsed.humidity) : DEFAULT_THRESHOLDS.humidity,
        gas: Number.isFinite(Number(parsed.gas ?? parsed.gasDanger)) ? Number(parsed.gas ?? parsed.gasDanger) : DEFAULT_THRESHOLDS.gas,
        temperatureWarning: Number.isFinite(Number(parsed.temperatureWarning ?? parsed.temperatureWarn)) ? Number(parsed.temperatureWarning ?? parsed.temperatureWarn) : DEFAULT_THRESHOLDS.temperatureWarning,
        gasWarning: Number.isFinite(Number(parsed.gasWarning ?? parsed.gasWarn)) ? Number(parsed.gasWarning ?? parsed.gasWarn) : DEFAULT_THRESHOLDS.gasWarning,
      };
    } catch (error) {
      return DEFAULT_THRESHOLDS;
    }
  })();
  const initialFanPreference = (() => {
    const storedPreference = window.localStorage.getItem('esp32FanPreference');

    if (!storedPreference) {
      return DEFAULT_FAN_PREFERENCE;
    }

    try {
      const parsed = JSON.parse(storedPreference);
      const legacyFanOn = Number(parsed.fanOn ?? parsed.temperatureThreshold ?? DEFAULT_FAN_PREFERENCE.fanOn);
      const candidate = {
        mode: parsed.mode === 'manual' ? 'manual' : 'auto',
        fanOn: legacyFanOn,
        fanOff: legacyFanOn - FAN_HYSTERESIS_C,
        manualFanOn: Boolean(parsed.manualFanOn),
      };
      return isValidConfiguration(initialThresholds, candidate) ? candidate : DEFAULT_FAN_PREFERENCE;
    } catch (error) {
      return DEFAULT_FAN_PREFERENCE;
    }
  })();
  const initialConfigurationIsValid = isValidConfiguration(initialThresholds, initialFanPreference);

  const [readings, setReadings] = useState(DEFAULT_READINGS);
  const [history, setHistory] = useState({
    temperature: [],
    humidity: [],
    gas: [],
  });
  const [thresholds, setThresholds] = useState(initialConfigurationIsValid ? initialThresholds : DEFAULT_THRESHOLDS);
  const [status, setStatus] = useState('Connecting to ESP32...');
  const [error, setError] = useState('');
  const [connectionUrl, setConnectionUrl] = useState(initialWsUrl);
  const [urlDraft, setUrlDraft] = useState(initialWsUrl);
  const [fanPreference, setFanPreference] = useState(initialConfigurationIsValid ? initialFanPreference : DEFAULT_FAN_PREFERENCE);
  const [manualFanDisplayState, setManualFanDisplayState] = useState(null);
  const [fanState, setFanState] = useState(null);
  const [emergency, setEmergency] = useState(false);
  const [emergencyReason, setEmergencyReason] = useState('SAFE');
  const [relay1State, setRelay1State] = useState(false);
  const [gasRaw, setGasRaw] = useState(null);
  const [alertCount, setAlertCount] = useState(0);
  const socketRef = useRef(null);
  const emergencyRef = useRef(false);
  const fanPreferenceRef = useRef(fanPreference);
  const thresholdsRef = useRef(thresholds);

  fanPreferenceRef.current = fanPreference;
  thresholdsRef.current = thresholds;

  const pushHistory = (nextReadings) => {
    setHistory((previous) => ({
      temperature: [...previous.temperature.slice(-CHART_LENGTH + 1), nextReadings.temperature],
      humidity: [...previous.humidity.slice(-CHART_LENGTH + 1), nextReadings.humidity],
      gas: [...previous.gas.slice(-CHART_LENGTH + 1), nextReadings.gas],
    }));
  };

  useEffect(() => {
    window.localStorage.setItem('esp32Thresholds', JSON.stringify(thresholds));
  }, [thresholds]);

  useEffect(() => {
    window.localStorage.setItem('esp32FanPreference', JSON.stringify(fanPreference));
  }, [fanPreference]);

  const updateThreshold = (key, nextValue) => {
    const numericValue = Number(nextValue);
    if (nextValue === '' || !Number.isFinite(numericValue)) {
      setError('Threshold must be a valid number.');
      return;
    }
    const candidate = {
      ...thresholds,
      [key]: numericValue,
    };
    if (!isValidConfiguration(candidate, fanPreference)) {
      setError('Invalid thresholds. Keep fan OFF below fan ON, fire above fan ON, and warning levels below emergency levels.');
      return;
    }
    setError('');
    setThresholds((previous) => ({
      ...previous,
      [key]: numericValue,
    }));
  };

  const resetThresholds = () => {
    setThresholds(DEFAULT_THRESHOLDS);
    setFanPreference(DEFAULT_FAN_PREFERENCE);
  };

  const sendThresholdConfiguration = useCallback((nextThresholds = thresholdsRef.current, nextFanPreference = fanPreferenceRef.current) => {
    if (!isValidConfiguration(nextThresholds, nextFanPreference)) {
      setError('Invalid threshold configuration.');
      return false;
    }
    const sent = sendEsp32Command(socketRef.current, {
      fanOnThreshold: nextFanPreference.fanOn,
      fanOffThreshold: nextFanPreference.fanOff,
      fireAlarmThreshold: nextThresholds.temperature,
      gasEmergencyThreshold: nextThresholds.gas,
      temperatureWarningThreshold: nextThresholds.temperatureWarning,
      gasWarningThreshold: nextThresholds.gasWarning,
    });
    if (sent) setError('');
    return sent;
  }, []);

  const sendFanMode = useCallback((nextPreference = fanPreferenceRef.current) => {
    const sent = sendEsp32Command(socketRef.current, {
      mode: nextPreference.mode,
      autoMode: nextPreference.mode === 'auto',
    });
    if (sent) setError('');
    return sent;
  }, []);

  const updateFanMode = (mode) => {
    const nextPreference = { ...fanPreference, mode };
    setManualFanDisplayState(null);
    setFanPreference(nextPreference);
    sendFanMode(nextPreference);
  };

  const updateFanThreshold = (value) => {
    const number = Number(value);
    if (value === '' || !Number.isFinite(number)) {
      setError('Fan threshold must be a valid number.');
      return;
    }
    const nextPreference = {
      ...fanPreference,
      fanOn: number,
      fanOff: number - FAN_HYSTERESIS_C,
    };
    if (!Number.isFinite(number) || !isValidConfiguration(thresholds, nextPreference)) {
      setError('Invalid fan thresholds. Fan ON must be above fan OFF and below the fire threshold.');
      return;
    }
    setError('');
    setFanPreference(nextPreference);
  };

  useEffect(() => {
    setWsUrl(connectionUrl);
    window.localStorage.setItem('esp32WsUrl', connectionUrl);

    const socket = connectToEsp32({
      onData: (payload) => {
        if (!payload) {
          return;
        }

        setReadings((previous) => {
          const next = {
            temperature: readSensorValue(payload.temperature ?? payload.temp),
            humidity: readSensorValue(payload.humidity),
            gas: readSensorValue(payload.gas ?? payload.gasPercent ?? payload.gasLevel),
          };

          if (Object.values(next).every((value) => Number.isFinite(value))) {
            pushHistory(next);
          }
          return next;
        });
        const telemetryThresholds = payload.thresholds && typeof payload.thresholds === 'object'
          ? payload.thresholds
          : {
            fanOn: payload.fanOnThreshold,
            fanOff: payload.fanOffThreshold,
            fire: payload.fireAlarmThreshold,
            gas: payload.gasEmergencyThreshold,
            temperatureWarning: payload.temperatureWarningThreshold,
            gasWarning: payload.gasWarningThreshold,
          };
        if (telemetryThresholds && Number.isFinite(Number(telemetryThresholds.fire ?? telemetryThresholds.fireAlarmThreshold))) {
          const confirmedThresholds = {
            ...thresholdsRef.current,
            temperature: Number(telemetryThresholds.fire ?? telemetryThresholds.fireAlarmThreshold),
            gas: Number(telemetryThresholds.gas ?? telemetryThresholds.gasEmergencyThreshold),
            temperatureWarning: Number(telemetryThresholds.temperatureWarning ?? telemetryThresholds.temperatureWarningThreshold),
            gasWarning: Number(telemetryThresholds.gasWarning ?? telemetryThresholds.gasWarningThreshold),
          };
          const confirmedFanPreference = {
            ...fanPreferenceRef.current,
            fanOn: Number(telemetryThresholds.fanOn ?? telemetryThresholds.fanOnThreshold),
          };
          confirmedFanPreference.fanOff = confirmedFanPreference.fanOn - FAN_HYSTERESIS_C;
          if (isValidConfiguration(confirmedThresholds, confirmedFanPreference)) {
            const thresholdsChanged = ['temperature', 'gas', 'temperatureWarning', 'gasWarning']
              .some((key) => confirmedThresholds[key] !== thresholdsRef.current[key]);
            if (thresholdsChanged) setThresholds(confirmedThresholds);
            if (confirmedFanPreference.fanOn !== fanPreferenceRef.current.fanOn
                || confirmedFanPreference.fanOff !== fanPreferenceRef.current.fanOff) {
              setFanPreference((previous) => ({
                ...previous,
                fanOn: confirmedFanPreference.fanOn,
                fanOff: confirmedFanPreference.fanOff,
              }));
            }
          }
        }
        const confirmedMode = typeof payload.mode === 'string'
          ? payload.mode.toLowerCase()
          : typeof payload.autoMode === 'boolean' ? payload.autoMode ? 'auto' : 'manual' : null;
        if (confirmedMode === 'auto' || confirmedMode === 'manual') {
          setFanPreference((previous) => previous.mode === confirmedMode
            ? previous
            : { ...previous, mode: confirmedMode });
        }
        if (typeof payload.fan === 'boolean') {
          setFanState(payload.fan);
        } else if (typeof payload.fanOn === 'boolean') {
          setFanState(payload.fanOn);
        } else if (payload.fan && typeof payload.fan === 'object') {
          setFanState(Boolean(payload.fan.on));
        } else if (typeof payload.fan === 'boolean') {
          setFanState(payload.fan);
        }
        const confirmedManualRequest = payload.manualFanCommand ?? payload.manualFanRequest;
        if (typeof confirmedManualRequest === 'boolean') {
          setFanPreference((previous) => previous.manualFanOn === confirmedManualRequest
            ? previous
            : { ...previous, manualFanOn: confirmedManualRequest });
        }
        setRelay1State(typeof payload.relay1Fan === 'boolean' ? payload.relay1Fan : Boolean(payload.fan ?? payload.fanOn));
        setGasRaw(Number.isFinite(Number(payload.gasRaw)) ? Number(payload.gasRaw) : null);
        const isEmergency = Boolean(payload.emergency);
        if (isEmergency && !emergencyRef.current) {
          setAlertCount((count) => count + 1);
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            new Notification(payload.emergencyReason || 'ESP32 emergency', { body: payload.status || 'Emergency cutoff active' });
          }
        }
        emergencyRef.current = isEmergency;
        setEmergency(isEmergency);
        setEmergencyReason(payload.emergencyReason || payload.status || 'SAFE');
        setStatus('Live telemetry');
        setError(payload.commandAccepted === false ? payload.message || 'ESP32 rejected the command.' : '');
      },
      onStatus: (nextStatus) => {
        setStatus(nextStatus);
      },
      onError: (message) => {
        setError(message);
      },
    });

    socketRef.current = socket;
    if (socket) {
      socket.addEventListener('open', () => {
        sendThresholdConfiguration();
        sendFanMode();
        if (fanPreferenceRef.current.mode === 'manual') {
          sendEsp32Command(socketRef.current, { fanCommand: fanPreferenceRef.current.manualFanOn });
        }
      });
    }

    return () => {
      socketRef.current = null;
      socket?.close();
    };
  }, [connectionUrl, sendFanMode, sendThresholdConfiguration]);

  useEffect(() => {
    if (socketRef.current?.readyState === WebSocket.OPEN) {
      sendThresholdConfiguration();
    }
  }, [fanPreference.fanOn, fanPreference.fanOff, sendThresholdConfiguration, thresholds]);

  const temperatureLevel = getStatusLevel(
    readings.temperature,
    thresholds.temperatureWarning ?? WARNING_THRESHOLDS.temperature,
    thresholds.temperature
  );
  const gasLevel = getStatusLevel(readings.gas, thresholds.gasWarning ?? WARNING_THRESHOLDS.gas, thresholds.gas);
  const overallLevel = emergency ? 2 : Math.max(temperatureLevel, gasLevel);

  const alerts = useMemo(() => {
    const generatedAlerts = [];

    if (emergencyReason === 'FIRE ALARM') {
      generatedAlerts.push('FIRE ALARM');
    } else if (temperatureLevel === 2) {
      generatedAlerts.push('Temperature is in danger range.');
    } else if (temperatureLevel === 1) {
      generatedAlerts.push('Temperature is above the warning threshold.');
    }

    if (emergencyReason === 'GAS LEAK') {
      generatedAlerts.push('GAS LEAK');
    } else if (gasLevel === 2) {
      generatedAlerts.push('Gas level is in danger range.');
    } else if (gasLevel === 1) {
      generatedAlerts.push('Gas level is above the warning threshold.');
    }

    if (emergencyReason === 'SENSOR FAULT') {
      generatedAlerts.push('SENSOR FAULT');
    } else if (emergency && generatedAlerts.length === 0) {
      generatedAlerts.push('Emergency cutoff is active.');
    }

    return generatedAlerts;
  }, [emergency, emergencyReason, gasLevel, temperatureLevel]);

  const hasReadings = Object.values(readings).every((value) => Number.isFinite(value));
  const systemState = emergency
    ? emergencyReason
    : fanState ? 'FAN ON' : hasReadings ? 'SAFE' : 'WAITING';
  const temperatureFanDemand = Number.isFinite(readings.temperature)
    && fanPreference.mode === 'auto'
    && readings.temperature >= fanPreference.fanOn
    && readings.temperature < thresholds.temperature;
  const displayedFanState = fanPreference.mode === 'manual' && manualFanDisplayState !== null
    ? manualFanDisplayState
    : fanState === null
      ? fanPreference.mode === 'manual' ? fanPreference.manualFanOn : temperatureFanDemand
      : fanState;
  const displayedRelay1State = fanPreference.mode === 'manual'
    && manualFanDisplayState !== null
    && !emergency
    ? manualFanDisplayState
    : relay1State;
  const isConnected = status === 'Live telemetry' || status === 'Connected to ESP32';
  const chartTemperature = buildLinePath(history.temperature, 0, 60);
  const chartHumidity = buildLinePath(history.humidity, 0, 100);
  const chartGas = buildLinePath(history.gas, 0, 100);

  const temperatureThresholdPath = buildThresholdPath(thresholds.temperature, 0, 60);
  const humidityThresholdPath = buildThresholdPath(thresholds.humidity, 0, 100);
  const gasThresholdPath = buildThresholdPath(thresholds.gas, 0, 100);

  const setManualFan = (on) => {
    if (fanPreference.mode !== 'manual' || emergency) return false;
    if (!sendEsp32Command(socketRef.current, { fanCommand: on })) {
      setError('Fan command not sent: WebSocket is disconnected.');
      return false;
    }
    setFanPreference((previous) => ({ ...previous, manualFanOn: on }));
    setError('');
    return true;
  };

  const resetEmergency = () => {
    if (!sendEsp32Command(socketRef.current, { resetEmergency: true })) {
      setError('Emergency reset not sent: WebSocket is disconnected.');
    }
  };

  return (
    <div className="container panel-shell">
      <header className="header">
        <div>
          <div className="eyebrow">Field control</div>
          <div className="brand">ESP32 Sensor Dashboard</div>
        </div>
        <div className="status-pill">
          <span className={`status-dot ${overallLevel === 2 ? 'danger' : overallLevel === 1 ? 'warning' : ''}`} />
          {status}
        </div>
        <form
          className="connection-form"
          onSubmit={(event) => {
            event.preventDefault();
            const nextUrl = event.currentTarget.elements.wsUrl.value.trim();
            setUrlDraft(nextUrl);
            setConnectionUrl(nextUrl);
          }}
        >
          <label htmlFor="wsUrl">WebSocket URL</label>
          <div className="connection-controls">
            <input id="wsUrl" name="wsUrl" value={urlDraft} onChange={(event) => setUrlDraft(event.target.value)} />
            <button type="submit">Connect</button>
          </div>
        </form>
      </header>

      <main className="grid">
        <section className="card">
          <div className="sensor-label">Temperature</div>
          <div className="sensor-readout">
            <div className="sensor-value">{Number.isFinite(readings.temperature) ? `${readings.temperature.toFixed(1)}°C` : '--'}</div>
            <div className="sensor-subtext">Fan ON {fanPreference.fanOn}°C / OFF {fanPreference.fanOff}°C (automatic 2°C hysteresis) · Fire {thresholds.temperature}°C</div>
          </div>
        </section>

        <section className="card">
          <div className="sensor-label">Humidity</div>
          <div className="sensor-readout">
            <div className="sensor-value">{Number.isFinite(readings.humidity) ? `${readings.humidity.toFixed(1)}%` : '--'}</div>
            <div className="sensor-subtext">Threshold {thresholds.humidity}%</div>
          </div>
        </section>

        <section className="card">
          <div className="sensor-label">Relative gas level (MQ-4)</div>
          <div className="sensor-readout">
            <div className="sensor-value">{Number.isFinite(readings.gas) ? `${readings.gas.toFixed(0)}%` : '--'}</div>
            <div className="sensor-subtext">Emergency {thresholds.gas}% · ADC {gasRaw ?? '--'}</div>
          </div>
        </section>
      </main>

      <section className="status-grid">
        <div className="status-tile">
          <small>System state</small>
          <strong className={systemState === 'SAFE' || systemState === 'FAN ON' ? 'safe' : emergency ? 'warning' : ''}>{systemState}</strong>
        </div>
        <div className="status-tile">
          <small>Operating mode</small>
          <strong>{fanPreference.mode.toUpperCase()}</strong>
        </div>
        <div className="status-tile">
          <small>Alert count</small>
          <strong>{alertCount}</strong>
        </div>
      </section>

      <div className="monitor-layout">
        <section className="chart-panel">
          <div className="panel-header">
            <h3>Live telemetry</h3>
            <span>Last 16 samples</span>
          </div>

          <svg viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`} className="chart" role="img" aria-label="Sensor chart">
            {[0, 1, 2, 3].map((line) => (
              <line
                key={line}
                x1={PADDING}
                x2={CHART_WIDTH - PADDING}
                y1={PADDING + line * 35}
                y2={PADDING + line * 35}
                className="chart-grid"
              />
            ))}
            <path d={temperatureThresholdPath} className="threshold-line temp" />
            <path d={humidityThresholdPath} className="threshold-line humidity" />
            <path d={gasThresholdPath} className="threshold-line gas" />
            <path d={chartTemperature} className="chart-line temperature" />
            <path d={chartHumidity} className="chart-line humidity" />
            <path d={chartGas} className="chart-line gas" />
          </svg>

          <div className="legend">
            <span><i className="legend-swatch temp" />Temperature</span>
            <span><i className="legend-swatch humidity" />Humidity</span>
            <span><i className="legend-swatch gas" />Gas</span>
            <span><i className="legend-swatch threshold" />Threshold</span>
          </div>
        </section>

        <aside className="side-panel">
          <div className="mini-box">
            <span className="mini-label">Output control</span>
            <div className="status-row">
              <span>Fan</span>
              <div className="fan-controls">
                <select
                  aria-label="Fan control mode"
                  value={fanPreference.mode}
                  onChange={(event) => updateFanMode(event.target.value)}
                >
                  <option value="auto">Auto</option>
                  <option value="manual">Manual</option>
                </select>
                <span className={`toggle ${displayedFanState ? 'on' : 'off'}`} aria-label={`Fan output ${displayedFanState ? 'ON' : 'OFF'}`}>
                  {displayedFanState ? 'ON' : 'OFF'}
                </span>
              </div>
            </div>
            <div className="fan-controls manual-fan-controls">
              <button type="button" onClick={() => {
                if (setManualFan(true)) setManualFanDisplayState(false);
              }} disabled={!isConnected || fanPreference.mode !== 'manual' || emergency}>Fan OFF</button>
              <button type="button" onClick={() => {
                if (setManualFan(false)) setManualFanDisplayState(true);
              }} disabled={!isConnected || fanPreference.mode !== 'manual' || emergency}>Fan ON</button>
            </div>
            <div className="status-row">
              <span>Relay 1 · Fan</span>
              <span className={`toggle ${displayedRelay1State ? 'on' : 'off'}`}>{displayedRelay1State ? 'ON' : 'OFF'}</span>
            </div>
          </div>

          <div className="mini-box threshold-editor">
            <div className="threshold-heading">
              <span className="mini-label">Alert &amp; fan settings</span>
              <button type="button" className="reset-button" onClick={resetThresholds}>Reset defaults</button>
            </div>
            <ThresholdControl
              id="tempThreshold"
              label="Fire alarm temperature"
              helpText="At or above this temperature, the ESP32 latches the fire safety alarm."
              min={Math.max(fanPreference.fanOn + 0.5, thresholds.temperatureWarning)}
              max={50}
              step={0.5}
              value={thresholds.temperature}
              unit="°C"
              onChange={(value) => updateThreshold('temperature', value)}
            />
            <ThresholdControl
              id="fanOnThreshold"
              label="Fan ON temperature"
              helpText="Uses live ESP32 temperature: fan turns ON at or above this value and turns OFF 2°C lower. Safety alarms can override fan control."
              min={FAN_HYSTERESIS_C}
              max={Math.min(80, thresholds.temperature - 0.5)}
              step={0.5}
              value={fanPreference.fanOn}
              unit="°C"
              onChange={updateFanThreshold}
            />
            <ThresholdControl
              id="humidityThreshold"
              label="Humidity chart guide"
              helpText="Reference line on the chart only; it does not trigger an alert."
              min={0}
              max={100}
              step={1}
              value={thresholds.humidity}
              unit="%"
              onChange={(value) => updateThreshold('humidity', value)}
            />
            <ThresholdControl
              id="temperatureWarningThreshold"
              label="Temperature warning level"
              helpText="A warning appears when the temperature rises above this value."
              min={0}
              max={thresholds.temperature}
              step={0.5}
              value={thresholds.temperatureWarning}
              unit="°C"
              onChange={(value) => updateThreshold('temperatureWarning', value)}
            />
            <ThresholdControl
              id="gasWarningThreshold"
              label="Gas warning level"
              helpText="A warning appears when the gas reading rises above this value."
              min={0}
              max={thresholds.gas}
              step={0.5}
              value={thresholds.gasWarning}
              unit="%"
              onChange={(value) => updateThreshold('gasWarning', value)}
            />
            <ThresholdControl
              id="gasThreshold"
              label="Gas emergency level"
              helpText="At or above this level, the ESP32 latches the gas safety alarm."
              min={thresholds.gasWarning}
              max={100}
              step={1}
              value={thresholds.gas}
              unit="%"
              onChange={(value) => updateThreshold('gas', value)}
            />
            <p className="sensor-subtext">Gas level is a relative ADC percentage, not calibrated concentration.</p>
            <button type="button" onClick={resetEmergency} disabled={!isConnected || !emergency}>Reset Emergency</button>
          </div>

          <div className="mini-box">
            <span className="mini-label">Conditions</span>
            <ul className="condition-list">
              <li>{!hasReadings ? 'Waiting for sensor data' : readings.temperature > thresholds.temperature ? 'Temperature above threshold' : 'Temperature safe'}</li>
              <li>{!hasReadings ? 'Waiting for sensor data' : readings.gas > thresholds.gas ? 'Gas above threshold' : 'Gas safe'}</li>
              <li>{!hasReadings ? 'No live readings yet' : alerts.length === 0 ? 'System safe' : 'System danger'}</li>
            </ul>
          </div>
        </aside>
      </div>

      <section className="alerts">
        <h3>Alerts</h3>
        {alerts.length > 0 ? (
          <ul>
            {alerts.map((alert) => (
              <li key={alert}>{alert}</li>
            ))}
          </ul>
        ) : (
          <p>{hasReadings ? 'All sensors operating within expected range.' : 'Waiting for live ESP32 sensor data.'}</p>
        )}
        {error ? <p className="alert-warning">{error}</p> : null}
      </section>

      <footer className="footer">Live readings via WebSocket • Configure REACT_APP_ESP32_WS_URL for your board</footer>
    </div>
  );
}

export default Dashboard;
