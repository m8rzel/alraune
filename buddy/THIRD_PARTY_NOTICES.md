# Third-party software in the desk buddy firmware

Contained in this folder:

- **Inter** and **Space Grotesk**, rendered as bitmaps in `firmware/lib/buddy/fonts_*.cpp`: SIL Open Font License 1.1, texts in
  `build/licenses/fonts/Inter-OFL.txt` and `build/licenses/fonts/SpaceGrotesk-OFL.txt`.
- **ESPHome**, start-up sequence of the display in `firmware/src/board_fnk0104n.cpp`: MIT License, text below.

Not contained, PlatformIO downloads them for the build. Whoever passes on a built firmware has to include their licenses:

- **ArduinoJson** 7.4.3, https://github.com/bblanchon/ArduinoJson: MIT License
- **LovyanGFX** 1.3.1 (only `fnk0104b`), https://github.com/lovyan03/LovyanGFX: see `license.txt` there
- **Arduino core for the ESP32**, https://github.com/espressif/arduino-esp32: GNU LGPL 2.1, with its libraries WiFi, NetworkClientSecure,
  ESPmDNS and Preferences. It contains ESP-IDF (Apache License 2.0) and with it, for the connection without a cable:
  **Mbed TLS** (Apache License 2.0), **lwIP** (BSD 3-Clause), **wpa_supplicant** (BSD 3-Clause) and the Wi-Fi libraries of Espressif in
  binary form (for use on Espressif chips only)

The app itself needs no further library for the buddy: TLS comes from Electron (BoringSSL), whose licenses are part of the app.

## ESPHome (MIT License)

Copyright (c) 2019 ESPHome

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR
ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH
THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
