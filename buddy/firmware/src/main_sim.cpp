// The device as a program on the Mac: same core as on the board, protocol lines over stdin/stdout. Lines with # control it:
//   #touch down|move|up x y (units, 240 wide)    #frame (answers "#frame <base64 RGB565>")    #light (r g b brightness)    #skip ms (moves the clock)
//   #power mV 0|1 (battery, cable to a computer)    #state (answers "#state <times restarted> <tones since the last question>")
// Used by buddy/sim/viewer.mjs and tests/buddy-firmware.test.ts.
#include <app.h>
#include <crypto.h>

#include <chrono>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <mutex>
#include <random>
#include <sstream>
#include <thread>
#include <vector>

using namespace buddy;

int main() {
  const char* keyFile = std::getenv("BUDDY_KEY_FILE");
  std::random_device rd;
  std::string key;
  if (keyFile) std::ifstream(keyFile) >> key;

  Platform p;
  p.write = [](const std::string& l) { std::cout << l << std::flush; };
  p.random = [&](uint8_t* out, size_t n) {
    for (size_t i = 0; i < n; i++) out[i] = uint8_t(rd());
  };
  p.loadKey = [&] { return key; };
  p.saveKey = [&](const std::string& k) {
    key = k;
    if (keyFile) std::ofstream(keyFile) << k;
    return true;
  };
  p.id = "51b0000000aa";
  p.firmware = BUDDY_VERSION;
  p.board = "simulator";
  p.mic = !std::getenv("BUDDY_NO_MIC");
  // Settings next to the key, if there is a file for it
  const std::string settingsFile = keyFile ? std::string(keyFile) + ".settings" : "";
  std::string settings;
  if (keyFile) std::getline(std::ifstream(settingsFile), settings);
  p.loadSettings = [&] { return settings; };
  p.saveSettings = [&](const std::string& s) {
    settings = s;
    if (keyFile) std::ofstream(settingsFile) << s;
  };
  int restarts = 0;
  std::string played;
  p.play = [&](Sound s, int volume) { played += std::string(" ") + "qdet"[int(s)] + std::to_string(volume); };
  p.restart = [&] { restarts++; };
  bool recording = false;
  p.record = [&](bool on) { recording = on; };

  static uint16_t px[PW * PH];
  Canvas canvas(px);
  App app(p, canvas);
  uint32_t skipped = 0;
  const auto t0 = std::chrono::steady_clock::now();
  const auto now = [&] { return skipped + uint32_t(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count()); };
  std::mutex lock;
  app.begin(now());

  std::thread([&] {
    // A quiet tone instead of a microphone: enough to test the way of the samples
    std::vector<int16_t> samples(800);
    for (int n = 0;;) {
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
      const std::lock_guard<std::mutex> g(lock);
      app.tick(now());
      if (!recording) continue;
      for (auto& s : samples) s = int16_t(600 * std::sin(n++ * 0.17f));
      app.audio(samples.data(), samples.size());
    }
  }).detach();

  for (std::string line; std::getline(std::cin, line);) {
    const std::lock_guard<std::mutex> g(lock);
    if (line[0] != '#') {
      line += "\n";
      app.feed(line.data(), line.size(), now());
      continue;
    }
    std::istringstream in(line);
    std::string what, kind;
    in >> what;
    if (what == "#touch") {
      int x = 0, y = 0;
      in >> kind >> x >> y;
      app.touch(kind == "down" ? Touch::Down : kind == "move" ? Touch::Move : Touch::Up, x, y, now());
    } else if (what == "#skip") {
      uint32_t ms = 0;
      in >> ms;
      skipped += ms;
      app.tick(now());
    } else if (what == "#power") {
      int mv = 0, usb = 0;
      in >> mv >> usb;
      app.power(mv, usb != 0, now());
    } else if (what == "#state") {
      std::cout << "#state " << restarts << played << std::endl;
      played.clear();
    } else if (what == "#light") {
      const Light l = app.light(now());
      std::cout << "#light " << int(l.r) << " " << int(l.g) << " " << int(l.b) << " " << app.brightness(now()) << std::endl;
    } else if (what == "#frame") {
      app.draw(now());
      std::cout << "#frame " << base64(reinterpret_cast<uint8_t*>(px), sizeof px) << std::endl;
    }
  }
  return 0;
}
