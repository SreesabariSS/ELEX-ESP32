# Getting Started with Create React App

This project was bootstrapped with [Create React App](https://github.com/facebook/create-react-app).

## Available Scripts

In the project directory, you can run:

### `npm start`

Runs the app in the development mode.\
Open [http://localhost:3000](http://localhost:3000) to view it in your browser.

The page will reload when you make changes.\
You may also see any lint errors in the console.

### `npm test`

Launches the test runner in the interactive watch mode.\
See the section about [running tests](https://facebook.github.io/create-react-app/docs/running-tests) for more information.

### `npm run build`

Builds the app for production to the `build` folder.\
It correctly bundles React in production mode and optimizes the build for the best performance.

The build is minified and the filenames include the hashes.\
Your app is ready to be deployed!

See the section about [deployment](https://facebook.github.io/create-react-app/docs/deployment) for more information.

### `npm run eject`

**Note: this is a one-way operation. Once you `eject`, you can't go back!**

If you aren't satisfied with the build tool and configuration choices, you can `eject` at any time. This command will remove the single build dependency from your project.

Instead, it will copy all the configuration files and the transitive dependencies (webpack, Babel, ESLint, etc) right into your project so you have full control over them. All of the commands except `eject` will still work, but they will point to the copied scripts so you can tweak them. At this point you're on your own.

You don't have to ever use `eject`. The curated feature set is suitable for small and middle deployments, and you shouldn't feel obligated to use this feature. However we understand that this tool wouldn't be useful if you couldn't customize it when you are ready for it.

## Learn More

You can learn more in the [Create React App documentation](https://facebook.github.io/create-react-app/docs/getting-started).

To learn React, check out the [React documentation](https://reactjs.org/).

### Code Splitting

This section has moved here: [https://facebook.github.io/create-react-app/docs/code-splitting](https://facebook.github.io/create-react-app/docs/code-splitting)

### Analyzing the Bundle Size

This section has moved here: [https://facebook.github.io/create-react-app/docs/analyzing-the-bundle-size](https://facebook.github.io/create-react-app/docs/analyzing-the-bundle-size)

### Making a Progressive Web App

This section has moved here: [https://facebook.github.io/create-react-app/docs/making-a-progressive-web-app](https://facebook.github.io/create-react-app/docs/making-a-progressive-web-app)

### Advanced Configuration

This section has moved here: [https://facebook.github.io/create-react-app/docs/advanced-configuration](https://facebook.github.io/create-react-app/docs/advanced-configuration)

### Deployment

This section has moved here: [https://facebook.github.io/create-react-app/docs/deployment](https://facebook.github.io/create-react-app/docs/deployment)

### `npm run build` fails to minify

This section has moved here: [https://facebook.github.io/create-react-app/docs/troubleshooting#npm-run-build-fails-to-minify](https://facebook.github.io/create-react-app/docs/troubleshooting#npm-run-build-fails-to-minify)

---

## ESP32 Sensor Dashboard

This repository includes a simple React dashboard that connects to an ESP32 over WebSocket to display temperature, humidity, and gas sensor readings, and shows alerts when thresholds are exceeded.

The included sensor example uses an MQ-4 analog output on GPIO 34 and a DHT11 on GPIO 4. Use a voltage divider on the MQ-4 analog output so the ESP32 ADC input never exceeds its allowed voltage. The OLED uses SDA 21 and SCL 22. Relay 1 (fan) is on GPIO 5 and is configured active-low; Relay 2 (protected-appliance cutoff) is on GPIO 18 and is configured active-low. The red and green LEDs use GPIO 25 and 26. The WebSocket server uses port 82. Gas is shown as a relative ADC percentage with its raw ADC reading, not as calibrated concentration.

Defaults are fan ON at 40 C, fan OFF at 38 C, fire alarm at 45 C, and gas emergency at 40%. Fan hysteresis retains the previous output between 38 C and 40 C. Fire, gas, or a failed DHT11 temperature/humidity reading latches the emergency cutoff until both sensor readings are valid and safe and **Reset Emergency** is selected in the dashboard. Relay polarity is configured separately with `FAN_RELAY_ACTIVE_LOW` and `EMERGENCY_RELAY_ACTIVE_LOW`; match each setting to its relay module. Relay 2 is active-low and energizes during an emergency; the supplied wiring assumption is that the protected supply passes through COM-NC, so energizing the relay opens that contact. For a fan that should run when commanded ON, use the fan relay's COM-NO contacts. Verify the relay module, contactor, and actual contact wiring before use. Use a properly rated, isolated contactor for appliance power and have mains wiring installed and checked by a qualified person. Do not connect mains loads directly to the ESP32 or an underspecified relay module.

The fire alarm threshold is independent of the fan setpoints and can be adjusted up to 50 C. Keep it above the fan ON threshold. The MQ-4 level is relative ADC percentage, not calibrated ppm; use the specified voltage divider to keep the ESP32 ADC input within range.

- Frontend: `src/components/Dashboard.js`, `src/services/esp32.js`
- ESP32 example sketch: `esp32_examples/esp32_ws_sensor.ino`
- Styles: `src/App.css`

Instructions for your sensor sketch:

1. In Arduino IDE, install the ESP32 board package and these libraries from **Library Manager**:
	- `WebSockets` by Markus Sattler
	- `Adafruit GFX Library`
	- `Adafruit SSD1306`
	- `DHT sensor library` by Adafruit
	- `Adafruit Unified Sensor` (the DHT library dependency)
	- `ArduinoJson` 7
2. Set the `WIFI_SSID` and `WIFI_PASSWORD` constants in the sketch to the Wi-Fi credentials. Wi-Fi is optional for local sensing and relay control; WebSocket telemetry and dashboard control require the same local network. Upload the sketch to the ESP32.
3. Open Arduino IDE **Serial Monitor** at `115200` baud. Wait for the line `ESP32 IP Address: ...` and copy that IP address.
4. Connect the computer running React to the same Wi-Fi network as the ESP32.
5. Create a `.env.local` file for the real board:

```env
REACT_APP_ESP32_WS_URL=ws://<ESP32_IP>:82
```

Replace `<ESP32_IP>` with the address printed by the ESP32, for example `ws://192.168.1.42:82`. Restart the React app after changing this value. You can also paste that URL into the **WebSocket URL** field in the dashboard and click **Connect**.
6. Run the React app:

```bash
npm install
npm start
```

Open `http://localhost:3000`. The status should change to `Live telemetry` and the dashboard should show temperature, humidity, and gas readings.

The dashboard sends complete threshold configurations as JSON. The ESP32 validates the complete set before applying any value and returns the confirmed configuration with current sensor, fan, relay, LED, mode, and emergency state. Manual fan commands are accepted only in Manual mode and never while emergency cutoff is active. Reset requests are rejected with a reason if either DHT11 reading is unavailable, temperature is at/above the fire threshold, or gas is at/above its emergency threshold. The dashboard reconnects after WebSocket loss; sensor sampling and local safety control continue without Wi-Fi. Browser emergency notifications are sent only when browser notification permission has already been granted; no external notification service is configured by default.

For a demo without hardware, run `npm run mock-esp32-server` in a second terminal before opening the app.

Troubleshooting:

- `Connection failed`: verify the IP address, port `82`, and that both devices are on the same Wi-Fi network. Do not use `localhost` for the ESP32.
- Stuck on `Waiting for live ESP32 sensor data`: confirm the Serial Monitor shows `WebSocket started`, then reload the dashboard.
- `OLED not found!`: check the OLED wiring and I2C address. The sketch expects SDA `21`, SCL `22`, and address `0x3C`.
- The MQ-4 percentage is an ADC-based estimate, not a calibrated ppm value. Calibrate it before using the displayed percentage for safety decisions.

Reference: Please consult the attached PDF for sensor datasheets and calibration details.
The firmware uses ArduinoJson 7 for structured WebSocket commands and telemetry.

#   E L E X - E S P 3 2  
 