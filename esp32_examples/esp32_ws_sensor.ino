#include <WiFi.h>
#include <WebSocketsServer.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <DHT.h>
#include <ArduinoJson.h>
#include <math.h>
#include <string.h>

const char* WIFI_SSID = "YOUR_WIFI_NAME";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";

#define DHTPIN 4
#define DHTTYPE DHT11
#define FAN_RELAY_PIN 5
#define EMERGENCY_RELAY_PIN 18
#define FAN_RELAY_ACTIVE_LOW true
#define EMERGENCY_RELAY_ACTIVE_LOW true
#define OLED_SDA 21
#define OLED_SCL 22
#define MQ4_PIN 34
#define RED_LED 25
#define GREEN_LED 26

const float DEFAULT_GAS_WARNING = 30.0;
const float DEFAULT_GAS_DANGER = 40.0;
const float DEFAULT_TEMP_WARNING = 35.0;
const float DEFAULT_FAN_ON_THRESHOLD = 40.0;
const float DEFAULT_FAN_OFF_THRESHOLD = 38.0;
const float DEFAULT_FIRE_ALARM_THRESHOLD = 45.0;
const unsigned long BLINK_INTERVAL_MS = 300;
const unsigned long SENSOR_INTERVAL_MS = 2000;
const unsigned long TELEMETRY_INTERVAL_MS = 1000;
const unsigned long OLED_INTERVAL_MS = 500;
const unsigned long WIFI_RETRY_INTERVAL_MS = 10000;

float gasWarningThreshold = DEFAULT_GAS_WARNING;
float gasDangerThreshold = DEFAULT_GAS_DANGER;
float tempWarningThreshold = DEFAULT_TEMP_WARNING;
float fanOnThreshold = DEFAULT_FAN_ON_THRESHOLD;
float fanOffThreshold = DEFAULT_FAN_OFF_THRESHOLD;
float fireAlarmThreshold = DEFAULT_FIRE_ALARM_THRESHOLD;

Adafruit_SSD1306 display(128, 64, &Wire, -1);
DHT dht(DHTPIN, DHTTYPE);
WebSocketsServer webSocket(82);

float temperature = NAN;
float humidity = NAN;
int mq4Raw = 0;
float gasPercent = 0.0;
bool automaticMode = true;
bool fanState = false;
bool manualFanRequest = false;
bool emergencyLatched = false;
bool startupSafetyCheck = true;
bool redLedState = false;
String emergencyReason = "SAFE";
unsigned long lastBlinkTime = 0;
unsigned long lastSensorTime = 0;
unsigned long lastTelemetryTime = 0;
unsigned long lastOLEDTime = 0;
unsigned long lastWiFiAttempt = 0;
bool oledReady = false;
bool wasWiFiConnected = false;

bool validThresholds(float nextFanOn, float nextFanOff, float nextFire, float nextGas) {
  return isfinite(nextFanOn)
      && isfinite(nextFanOff)
      && isfinite(nextFire)
      && isfinite(nextGas)
      && nextFanOff >= 0.0
      && nextFanOn > nextFanOff
      && nextFanOn <= 80.0
      && nextFire > nextFanOn
      && nextFire <= 50.0
      && nextGas >= 0.0
      && nextGas <= 100.0;
}

String systemStatus() {
  if (emergencyLatched) {
    return emergencyReason;
  }
  if (!automaticMode) {
    return "MANUAL MODE";
  }
  return fanState ? "FAN ON" : "SAFE";
}

void writeRelay(uint8_t pin, bool on, bool activeLow) {
  digitalWrite(pin, activeLow ? (on ? LOW : HIGH) : (on ? HIGH : LOW));
}

void updateEmergencyRelay() {
  writeRelay(EMERGENCY_RELAY_PIN, emergencyLatched, EMERGENCY_RELAY_ACTIVE_LOW);
}

void evaluateEmergency() {
  if (isnan(temperature) || isnan(humidity)) {
    emergencyLatched = true;
    emergencyReason = "SENSOR FAULT";
    startupSafetyCheck = false;
  } else if (temperature >= fireAlarmThreshold && gasPercent >= gasDangerThreshold) {
    emergencyLatched = true;
    emergencyReason = "FIRE + GAS ALARM";
    startupSafetyCheck = false;
  } else if (temperature >= fireAlarmThreshold) {
    emergencyLatched = true;
    emergencyReason = "FIRE ALARM";
    startupSafetyCheck = false;
  } else if (gasPercent >= gasDangerThreshold) {
    emergencyLatched = true;
    emergencyReason = "GAS LEAK";
    startupSafetyCheck = false;
  } else if (startupSafetyCheck) {
    emergencyLatched = false;
    emergencyReason = "SAFE";
    startupSafetyCheck = false;
  }
  updateEmergencyRelay();
}

void controlFan() {
  if (emergencyLatched || isnan(temperature)) {
    fanState = false;
  } else if (!automaticMode) {
    fanState = manualFanRequest;
  } else {
    if (temperature >= fanOnThreshold) {
      fanState = true;
    } else if (temperature <= fanOffThreshold) {
      fanState = false;
    }
  }
  writeRelay(FAN_RELAY_PIN, fanState, FAN_RELAY_ACTIVE_LOW);
}

void updateLED() {
  if (emergencyLatched) {
    digitalWrite(GREEN_LED, LOW);
    if (millis() - lastBlinkTime >= BLINK_INTERVAL_MS) {
      lastBlinkTime = millis();
      redLedState = !redLedState;
      digitalWrite(RED_LED, redLedState ? HIGH : LOW);
    }
    return;
  }

  redLedState = false;
  digitalWrite(RED_LED, LOW);
  digitalWrite(GREEN_LED, HIGH);
}

void readSensors() {
  const float nextTemperature = dht.readTemperature();
  const float nextHumidity = dht.readHumidity();
  temperature = nextTemperature;
  humidity = nextHumidity;
  mq4Raw = analogRead(MQ4_PIN);
  gasPercent = (mq4Raw / 4095.0) * 100.0;

  evaluateEmergency();
  controlFan();
  updateLED();
}

void sendTelemetry(uint8_t client = 255, bool commandAccepted = true, const char* message = "") {
  JsonDocument doc;
  if (isnan(temperature)) {
    doc["temperature"] = nullptr;
  } else {
    doc["temperature"] = temperature;
  }
  if (isnan(humidity)) {
    doc["humidity"] = nullptr;
  } else {
    doc["humidity"] = humidity;
  }
  doc["gas"] = gasPercent;
  doc["gasRaw"] = mq4Raw;
  doc["mode"] = automaticMode ? "auto" : "manual";
  doc["autoMode"] = automaticMode;
  doc["fan"] = fanState;
  doc["manualFanCommand"] = manualFanRequest;
  doc["relay1Fan"] = fanState;
  doc["relay2Cutoff"] = emergencyLatched;
  doc["redLed"] = redLedState;
  doc["greenLed"] = !emergencyLatched;
  doc["emergency"] = emergencyLatched;
  doc["emergencyReason"] = emergencyLatched ? emergencyReason : "SAFE";
  doc["status"] = systemStatus();
  doc["fanOnThreshold"] = fanOnThreshold;
  doc["fanOffThreshold"] = fanOffThreshold;
  doc["fireAlarmThreshold"] = fireAlarmThreshold;
  doc["gasEmergencyThreshold"] = gasDangerThreshold;
  doc["temperatureWarningThreshold"] = tempWarningThreshold;
  doc["gasWarningThreshold"] = gasWarningThreshold;
  doc["commandAccepted"] = commandAccepted;
  if (message[0] != '\0') {
    doc["message"] = message;
  }

  String output;
  serializeJson(doc, output);
  Serial.println(output);
  if (client == 255) {
    webSocket.broadcastTXT(output);
  } else {
    webSocket.sendTXT(client, output);
  }
}

bool readOptionalFloat(JsonObject doc, const char* key, float& value) {
  if (!doc.containsKey(key)) {
    return true;
  }
  if (!doc[key].is<float>()) {
    return false;
  }
  value = doc[key].as<float>();
  return true;
}

bool readThresholdConfiguration(
  JsonObject doc,
  float& nextFanOn,
  float& nextFanOff,
  float& nextFire,
  float& nextGas,
  float& nextTemperatureWarning,
  float& nextGasWarning
) {
  if (!readOptionalFloat(doc, "fanOnThreshold", nextFanOn)
      || !readOptionalFloat(doc, "fanOffThreshold", nextFanOff)
      || !readOptionalFloat(doc, "fireAlarmThreshold", nextFire)
      || !readOptionalFloat(doc, "gasEmergencyThreshold", nextGas)
      || !readOptionalFloat(doc, "temperatureWarningThreshold", nextTemperatureWarning)
      || !readOptionalFloat(doc, "gasWarningThreshold", nextGasWarning)) {
    return false;
  }

  if (!validThresholds(nextFanOn, nextFanOff, nextFire, nextGas)
      || !isfinite(nextTemperatureWarning)
      || nextTemperatureWarning < 0.0
      || nextTemperatureWarning > nextFire
      || !isfinite(nextGasWarning)
      || nextGasWarning < 0.0
      || nextGasWarning > nextGas) {
    return false;
  }

  return true;
}

void processCommand(uint8_t client, const String& message) {
  JsonDocument doc;
  if (deserializeJson(doc, message)) {
    sendTelemetry(client, false, "Invalid JSON command");
    return;
  }

  if (doc["resetEmergency"].is<bool>() && doc["resetEmergency"].as<bool>()) {
    if (isnan(temperature) || isnan(humidity)) {
      sendTelemetry(client, false, "Reset denied: DHT11 reading is unavailable");
      return;
    }
    if (temperature >= fireAlarmThreshold) {
      sendTelemetry(client, false, "Reset denied: temperature is at or above the fire threshold");
      return;
    }
    if (gasPercent >= gasDangerThreshold) {
      sendTelemetry(client, false, "Reset denied: gas level is at or above the emergency threshold");
      return;
    }
    emergencyLatched = false;
    emergencyReason = "SAFE";
    controlFan();
    updateEmergencyRelay();
    updateLED();
    updateOLED();
    sendTelemetry(client, true, "Emergency reset accepted");
    return;
  }

  float nextFanOn = fanOnThreshold;
  float nextFanOff = fanOffThreshold;
  float nextFire = fireAlarmThreshold;
  float nextGas = gasDangerThreshold;
  float nextTemperatureWarning = tempWarningThreshold;
  float nextGasWarning = gasWarningThreshold;
    if (!readThresholdConfiguration(
      doc.as<JsonObject>(),
      nextFanOn,
      nextFanOff,
      nextFire,
      nextGas,
      nextTemperatureWarning,
      nextGasWarning)) {
    sendTelemetry(client, false, "Invalid threshold configuration");
    return;
  }

  bool nextAutomaticMode = automaticMode;
  if (doc["mode"].is<const char*>()) {
    String requestedMode = doc["mode"].as<String>();
    requestedMode.toLowerCase();
    if (requestedMode == "auto") {
      nextAutomaticMode = true;
    } else if (requestedMode == "manual") {
      nextAutomaticMode = false;
    } else {
      sendTelemetry(client, false, "Mode must be auto or manual");
      return;
    }
  }
  if (doc["autoMode"].is<bool>()) {
    nextAutomaticMode = doc["autoMode"].as<bool>();
  }

  bool nextManualFanCommand = manualFanRequest;
  if (doc.containsKey("fanCommand")) {
    if (!doc["fanCommand"].is<bool>() || nextAutomaticMode || emergencyLatched) {
      sendTelemetry(client, false, "Manual fan command rejected in current state");
      return;
    }
    nextManualFanCommand = doc["fanCommand"].as<bool>();
  }

  fanOnThreshold = nextFanOn;
  fanOffThreshold = nextFanOff;
  fireAlarmThreshold = nextFire;
  gasDangerThreshold = nextGas;
  tempWarningThreshold = nextTemperatureWarning;
  gasWarningThreshold = nextGasWarning;
  automaticMode = nextAutomaticMode;
  manualFanRequest = nextManualFanCommand;
  readSensors();
  updateOLED();
  sendTelemetry(client, true, "Command applied");
}

void webSocketEvent(uint8_t client, WStype_t type, uint8_t* payload, size_t length) {
  if (type == WStype_CONNECTED) {
    Serial.print("WEB CLIENT CONNECTED: ");
    Serial.println(client);
    sendTelemetry(client);
    return;
  }

  if (type == WStype_DISCONNECTED) {
    Serial.print("WEB CLIENT DISCONNECTED: ");
    Serial.println(client);
    return;
  }

  if (type == WStype_TEXT) {
    String message;
    for (size_t index = 0; index < length; index++) {
      message += (char)payload[index];
    }
    Serial.print("WEB COMMAND: ");
    Serial.println(message);
    processCommand(client, message);
  }
}

void updateOLED() {
  if (!oledReady) {
    return;
  }
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);
  display.setCursor(0, 0);
  display.print("SMART ROOM ");
  display.println(automaticMode ? "AUTO" : "MANUAL");
  display.setCursor(0, 9);
  display.print("Temp: ");
  if (isnan(temperature)) display.println("ERROR");
  else { display.print(temperature, 1); display.println(" C"); }
  display.setCursor(0, 18);
  display.print("Humidity: ");
  if (isnan(humidity)) display.println("ERROR");
  else { display.print(humidity, 0); display.println("%"); }
  display.setCursor(0, 27);
  display.print("Rel gas:");
  display.print(gasPercent, 0);
  display.print("% ADC:");
  display.println(mq4Raw);
  display.setCursor(0, 36);
  display.print("Fan: ");
  display.println(fanState ? "ON" : "OFF");
  display.setCursor(0, 45);
  display.print("R2 cutoff: ");
  display.println(emergencyLatched ? "ON" : "OFF");
  display.setCursor(0, 54);
  display.println(systemStatus());
  display.display();
}

void setup() {
  Serial.begin(115200);
  pinMode(FAN_RELAY_PIN, OUTPUT);
  pinMode(EMERGENCY_RELAY_PIN, OUTPUT);
  pinMode(RED_LED, OUTPUT);
  pinMode(GREEN_LED, OUTPUT);
  pinMode(MQ4_PIN, INPUT);
  digitalWrite(RED_LED, LOW);
  digitalWrite(GREEN_LED, LOW);
  writeRelay(FAN_RELAY_PIN, false, FAN_RELAY_ACTIVE_LOW);
  emergencyLatched = true;
  emergencyReason = "SENSOR FAULT";
  updateEmergencyRelay();
  updateLED();
  dht.begin();
  Wire.begin(OLED_SDA, OLED_SCL);
  oledReady = display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  if (!oledReady) {
    Serial.println("OLED NOT FOUND!");
  } else {
    display.clearDisplay();
    display.display();
  }
  analogReadResolution(12);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  lastWiFiAttempt = millis();
  webSocket.begin();
  webSocket.onEvent(webSocketEvent);
  Serial.println("WebSocket started on port 82");
  readSensors();
  updateOLED();
  lastSensorTime = millis();
  lastOLEDTime = millis();
  lastTelemetryTime = millis();
}

void loop() {
  webSocket.loop();
  updateLED();
  if (WiFi.status() == WL_CONNECTED) {
    lastWiFiAttempt = millis();
    if (!wasWiFiConnected) {
      wasWiFiConnected = true;
      Serial.print("Wi-Fi connected. ESP32 IP: ");
      Serial.println(WiFi.localIP());
    }
  } else if (millis() - lastWiFiAttempt >= WIFI_RETRY_INTERVAL_MS) {
    wasWiFiConnected = false;
    lastWiFiAttempt = millis();
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }

  if (millis() - lastSensorTime >= SENSOR_INTERVAL_MS) {
    lastSensorTime = millis();
    readSensors();
  }
  if (millis() - lastOLEDTime >= OLED_INTERVAL_MS) {
    lastOLEDTime = millis();
    updateOLED();
  }
  if (millis() - lastTelemetryTime >= TELEMETRY_INTERVAL_MS) {
    lastTelemetryTime = millis();
    sendTelemetry();
  }
}
