// The device: serial port, picture, touch, microphone, LED. The board itself is behind board.h, everything else in lib/buddy.
#include <Arduino.h>
#include <ESP_I2S.h>
#include <Preferences.h>
#include <app.h>
#include <crypto.h>
#include <esp_heap_caps.h>
#include <esp_mac.h>
#include <esp_random.h>
#include <freertos/stream_buffer.h>
#include <nvs_flash.h>

#include <atomic>
#include <vector>

#include "air.h"
#include "board.h"
#include "vault.h"

namespace {
constexpr uint8_t kCodec = 0x18, kMicGain = 6;
/** Digital on top: speech from arm's length is only about 200 of 32768 otherwise (measured on the FNK0104N). */
constexpr int kBoost = 6;
constexpr int kRate = 16000;
constexpr size_t kAudioChunk = 1200;  // 75 ms, as a line below kMaxLine

Preferences store;
I2SClass i2s;
buddy::Platform platform;
buddy::Canvas* canvas = nullptr;
buddy::App* app = nullptr;
StreamBufferHandle_t samples = nullptr;
std::atomic<bool> recording{false};
/** Connection without a cable the main loop is talking to. */
uint32_t airNumber = 0;
/** Tone on its way to the speaker; a new one or a recording ends it. */
QueueHandle_t tones = nullptr;
std::atomic<uint32_t> toneNumber{0};
bool i2sReady = false, displayOk = false;
#ifdef BUDDY_DIAG
uint32_t touches = 0;
/** "#dial": where to connect to in a test, instead of the paired Mac. */
std::string dialAs, dialKey;
buddy::MacAddress dialTo;
#endif

bool reg(uint8_t address, uint8_t value) {
  return board::i2cWrite(kCodec, address, value);
}

/** ES8311: 16 kHz, 16 bit, MCLK 256 x rate; microphone on, speaker path silent. */
bool startCodec() {
  if (!reg(0x00, 0x1F)) return false;
  delay(20);
  static const uint8_t setup[][2] = {{0x00, 0x00}, {0x00, 0x80}, {0x01, 0x3F}, {0x02, 0x00}, {0x03, 0x10}, {0x04, 0x20}, {0x05, 0x00}, {0x06, 0x03}, {0x07, 0x00}, {0x08, 0xFF},
                                     {0x09, 0x0C}, {0x0A, 0x0C}, {0x0D, 0x01}, {0x0E, 0x02}, {0x12, 0x00}, {0x13, 0x10}, {0x1C, 0x6A}, {0x37, 0x08}, {0x32, 0x00},
                                     {0x17, 0xBF}, {0x14, 0x1A}, {0x15, 0x40}, {0x16, kMicGain}, {0x45, 0x00}};
  for (const auto& r : setup)
    if (!reg(r[0], r[1])) return false;
  return true;
}

/** Reads stereo from the codec and passes on the left channel while recording. */
void microphone(void*) {
  static int16_t stereo[800], mono[400];
  for (;;) {
    if (!recording) {
      vTaskDelay(pdMS_TO_TICKS(10));
      continue;
    }
    const size_t frames = i2s.readBytes(reinterpret_cast<char*>(stereo), sizeof stereo) / 4;
    for (size_t i = 0; i < frames; i++) mono[i] = int16_t(std::clamp(stereo[i * 2] * kBoost, -32768, 32767));
    if (recording && frames) xStreamBufferSend(samples, mono, frames * 2, 0);
  }
}

struct Tone {
  std::vector<int16_t>* samples;
  uint32_t number;
};

/** Writes tones to the codec. The amplifier is only on while there is something to hear: it hisses and draws current. */
void speaker(void*) {
  static int16_t stereo[2 * 256];
  for (;;) {
    Tone t;
    xQueueReceive(tones, &t, portMAX_DELAY);
    const auto current = [&] { return toneNumber == t.number && !recording; };
    if (current()) digitalWrite(board::audio.amplifier, LOW);
    // 40 ms of silence before and after: the amplifier wakes up, the last samples leave the buffers
    const size_t pad = kRate / 25, total = t.samples->size() + 2 * pad;
    for (size_t at = 0; at < total && current(); at += 256) {
      for (size_t i = 0; i < 256; i++) {
        const size_t k = at + i;
        stereo[2 * i] = stereo[2 * i + 1] = k < pad || k >= pad + t.samples->size() ? 0 : (*t.samples)[k - pad];
      }
      i2s.write(reinterpret_cast<const uint8_t*>(stereo), sizeof stereo);
    }
    if (current()) vTaskDelay(pdMS_TO_TICKS(100));
    if (toneNumber == t.number) digitalWrite(board::audio.amplifier, HIGH);
    delete t.samples;
  }
}

void play(buddy::Sound sound, int volume) {
  if (recording) return;
  // 0 dB; a recording switches this path off again
  if (!reg(0x32, 0xBF)) return;
  const Tone t{new std::vector<int16_t>(buddy::tone(sound, volume)), ++toneNumber};
  if (xQueueSend(tones, &t, 0) == pdTRUE) return;
  delete t.samples;
  digitalWrite(board::audio.amplifier, HIGH);
}

void pollBattery(uint32_t now) {
  static uint32_t at = 0;
  static bool plugged = false, first = true;
  // The driver reports short gaps on a healthy cable too
  static uint32_t seen = 0;
  if (Serial.isPlugged()) seen = now;
  const bool usb = seen && now - seen < 1500;
  if (!first && usb == plugged && now - at < 5000) return;
  at = now;
  first = false;
  plugged = usb;
  int sum = 0;
  for (int i = 0; i < 16; i++) sum += analogReadMilliVolts(board::battery);
  app->power(sum * 2 / 16, usb, now);
}

void record(bool on) {
  if (on) digitalWrite(board::audio.amplifier, HIGH);
  if (on && i2sReady) {
    startCodec();
    xStreamBufferReset(samples);
  }
  recording = on;
}

void pollAir(uint32_t now) {
  static uint32_t since = 0, at = 0;
  static buddy::Wifi wifi;
  const air::Input in = air::receive();
  if (in.connection != airNumber) {
    airNumber = in.connection;
    since = now;
    app->airClosed(now);
  }
  if (!in.data.empty()) app->feed(in.data.data(), in.data.size(), now, buddy::Way::Air);
  // The Mac fell silent or the proof failed: a new connection instead of waiting on this one
  if (app->connected(buddy::Way::Air)) since = now;
  else if (now - since > 8000) air::drop(airNumber), since = now;
  if (now - at < 100) return;
  at = now;
#ifdef BUDDY_DIAG
  if (!dialAs.empty()) {
    static uint32_t lines = 0;
    if (!in.data.empty()) Serial.printf("#air %lu bytes, %lu connections, heap=%lu least=%lu block=%lu\n", (unsigned long)in.data.size(), (unsigned long)in.connection, (unsigned long)ESP.getFreeHeap(), (unsigned long)ESP.getMinFreeHeap(), (unsigned long)ESP.getMaxAllocHeap()), lines++;
    air::target(true, dialAs, dialKey, dialTo);
    if (air::view(wifi)) app->wifi(wifi, now), Serial.printf("#wifi radio=%d bars=%d problem=%s\n", wifi.radio, wifi.bars, wifi.problem.c_str());
    return;
  }
#endif
  air::target(app->wantsAir(), app->tlsIdentity(), app->tlsKey(), app->address());
  if (air::view(wifi)) app->wifi(wifi, now);
}

void pollTouch(uint32_t now) {
  static bool down = false;
  static int x = 0, y = 0;
  static uint32_t at = 0, lost = 0;
  if (now - at < 12) return;
  at = now;
  int px = 0, py = 0;
  if (board::touch(px, py)) {
    x = int(px / buddy::kScale);
    y = int(py / buddy::kScale);
#ifdef BUDDY_DIAG
    touches++;
    if (!down) Serial.printf("#touch %d %d\n", px, py);
#endif
    app->touch(down ? buddy::Touch::Move : buddy::Touch::Down, x, y, now);
    down = true;
    lost = now;
  } else if (down && now - lost > 40) {
    // A single missed reading is not a finger lifted
    down = false;
    app->touch(buddy::Touch::Up, x, y, now);
  }
}
#ifdef BUDDY_DIAG
// Only in the build for checking a board (env fnk0104n-diag): "#diag" reports, "#mic" sends 4 s of sound as base64 lines.
uint32_t frames = 0, drawMs = 0, showMs = 0, diagMs = 0;
size_t micLeft = 0;
void diagnose(const char* in, size_t n) {
  // A line may come in pieces
  static std::string line;
  line.append(in, n);
  if (line.back() != '\n') return;
  const std::string text = std::move(line);
  line.clear();
  if (text.find("#diag") != std::string::npos) {
    const uint32_t span = std::max<uint32_t>(1, millis() - diagMs);
    Serial.printf("#diag display=%d codec=%d fps=%.1f draw=%.1fms show=%.1fms touches=%lu heap=%lu psram=%lu\n", displayOk, i2sReady, frames * 1000.0f / span, drawMs / float(std::max<uint32_t>(1, frames)),
                  showMs / float(std::max<uint32_t>(1, frames)), (unsigned long)touches, (unsigned long)ESP.getFreeHeap(), (unsigned long)ESP.getFreePsram());
    Serial.printf("#battery %lu mV usb=%d\n", (unsigned long)analogReadMilliVolts(board::battery) * 2, Serial.isPlugged());
    frames = drawMs = showMs = 0;
    diagMs = millis();
  }
  // #dial {"as":identity,"key":secret,"to":{"host","port","ips"}}: tries the encrypted connection without touching the pairing
  const size_t dial = text.find("#dial ");
  JsonDocument o;
  if (dial != std::string::npos && deserializeJson(o, text.substr(dial + 6)) == DeserializationError::Ok) {
    dialAs = o["as"] | "", dialKey = o["key"] | "";
    dialTo.read(o["to"].as<JsonObjectConst>());
    Serial.printf("#dial %d\n", dialTo.known());
  }
  if (text.find("#tone") != std::string::npos) play(buddy::Sound::Test, 40);
  if (text.find("#mic") != std::string::npos) {
    record(true);
    micLeft = kRate * 4;
  }
}
#endif
}  // namespace

void setup() {
  Serial.setRxBufferSize(16384);
  Serial.setTxBufferSize(16384);
  Serial.begin(115200);
  // A Mac that does not read must not stop the display
  Serial.setTxTimeoutMs(20);
  pinMode(board::audio.amplifier, OUTPUT);
  digitalWrite(board::audio.amplifier, HIGH);  // off
  rgbLedWrite(board::rgb, 0, 0, 0);
  displayOk = board::begin();
  canvas = new buddy::Canvas(board::allocate());

  // The codec sits on the bus of the touch controller. No answer: no microphone, the Mac's is used
  samples = xStreamBufferCreate(kRate * 2, kAudioChunk * 2);
  i2s.setPins(board::audio.bclk, board::audio.ws, board::audio.dout, board::audio.din, board::audio.mclk);
  i2sReady = i2s.begin(I2S_MODE_STD, kRate, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO) && startCodec();
  if (i2sReady) xTaskCreatePinnedToCore(microphone, "mic", 4096, nullptr, 5, nullptr, 0);

  store.begin("alraune-buddy", false);
  uint8_t mac[6];
  esp_efuse_mac_get_default(mac);
  platform.id = buddy::toHex(mac, 6);
  platform.firmware = BUDDY_VERSION;
  platform.board = board::name;
  platform.mic = i2sReady;
  platform.write = [](const std::string& l, buddy::Way way) {
    if (way == buddy::Way::Air) return air::send(l, airNumber);
    Serial.write(reinterpret_cast<const uint8_t*>(l.data()), l.size());
  };
  platform.random = [](uint8_t* out, size_t n) { esp_fill_random(out, n); };
  platform.loadKey = [] {
    // Firmware before 1.2 kept it readable: take it over once, so that the pairing stays
    const std::string old = store.isKey("key") ? store.getString("key", "").c_str() : "";
    if (old.size() == 64 && vault::put(store, "pairing", old) && vault::get(store, "pairing") == old) store.remove("key");
    const std::string key = vault::get(store, "pairing");
    return key.empty() ? old : key;
  };
  platform.saveKey = [](const std::string& k) { return vault::put(store, "pairing", k) && (!store.isKey("key") || store.remove("key")); };
  platform.record = record;
  platform.loadSettings = [] { return std::string(store.getString("settings", "").c_str()); };
  platform.saveSettings = [](const std::string& s) { s.empty() ? store.remove("settings") : store.putString("settings", s.c_str()) > 0; };
  platform.loadAddress = [] { return std::string(store.getString("address", "").c_str()); };
  platform.saveAddress = [](const std::string& s) {
    if (s == store.getString("address", "").c_str()) return;
    s.empty() ? store.remove("address") : store.putString("address", s.c_str()) > 0;
  };
  platform.wifiOn = air::on;
  platform.wifiScan = air::scan;
  platform.wifiJoin = air::join;
  platform.wifiForget = air::forget;
  // Removing single entries only marks them as gone; this really empties the memory. The device restarts right after it
  platform.erase = [] {
    store.end();
    nvs_flash_deinit();
    nvs_flash_erase();
  };
  platform.restart = [] {
    board::backlight(0);
    Serial.flush();
    ESP.restart();
  };
  if (i2sReady) {
    tones = xQueueCreate(4, sizeof(Tone));
    xTaskCreatePinnedToCore(speaker, "tone", 4096, nullptr, 4, nullptr, 0);
    platform.play = play;
  }
  air::begin();
  app = new buddy::App(platform, *canvas);
  app->begin(millis());
}

void loop() {
  const uint32_t now = millis();
  static char in[1024];
  while (Serial.available()) {
    const size_t n = Serial.read(reinterpret_cast<uint8_t*>(in), sizeof in);
    if (!n) break;
#ifdef BUDDY_DIAG
    diagnose(in, n);
#endif
    app->feed(in, n, now);
  }
  static int16_t chunk[kAudioChunk];
  while (recording && xStreamBufferBytesAvailable(samples) >= sizeof chunk) {
    xStreamBufferReceive(samples, chunk, sizeof chunk, 0);
#ifdef BUDDY_DIAG
    if (micLeft) {
      Serial.printf("#pcm %s\n", buddy::base64(reinterpret_cast<uint8_t*>(chunk), sizeof chunk).c_str());
      micLeft -= std::min(micLeft, kAudioChunk);
      if (!micLeft) {
        record(false);
        Serial.println("#end");
      }
    }
#endif
    app->audio(chunk, kAudioChunk);
  }
  pollTouch(now);
  pollBattery(now);
  pollAir(now);
  app->tick(now);
#ifdef BUDDY_DIAG
  const uint32_t t0 = millis();
  if (app->draw(now)) {
    const uint32_t t1 = millis();
    board::show(canvas->pixels());
    frames++;
    drawMs += t1 - t0;
    showMs += millis() - t1;
  }
#else
  if (app->draw(now)) board::show(canvas->pixels());
#endif

  static int bright = -1;
  const int want = app->brightness(now);
  if (want != bright) board::backlight(bright = want);
  static uint32_t lightAt = 0;
  static buddy::Light shown;
  const buddy::Light l = app->light(now);
  if (now - lightAt > 40 && (l.r != shown.r || l.g != shown.g || l.b != shown.b)) {
    lightAt = now;
    shown = l;
    rgbLedWrite(board::rgb, l.r, l.g, l.b);
  }
  // Dark display: nothing to paint, the finger may wait a moment
  delay(bright == 0 && !recording ? 15 : 1);
}
