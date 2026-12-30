// Device side of the protocol (buddy/PROTOCOL.md): handshake, pairing, signed messages. Counterpart of src/main/buddy/session.ts.
#pragma once
#include <ArduinoJson.h>

#include <cstdint>
#include <functional>
#include <string>

#include "settings.h"
#include "wlan.h"

namespace buddy {
constexpr int kProtocol = 1;
constexpr size_t kMaxLine = 6000;
/** Nothing valid from the Mac for this long: the connection is gone and everything shown is cleared. */
constexpr uint32_t kSilenceMs = 40000;
/** The same without a cable: there the Mac calls every five seconds. */
constexpr uint32_t kAirSilenceMs = 16000;
constexpr uint32_t kCodeMs = 120000;
/** Edge of a project icon in pixels; the Mac sends them in exactly this size. */
constexpr int kIconEdge = BUDDY_WIDTH * 32 / 240;

/** Ways to the Mac: the cable, or the encrypted connection in the home network. */
enum class Way { Cable, Air };

/** What differs between board and simulator. */
struct Platform {
  std::function<void(const std::string& line, Way way)> write;
  std::function<void(uint8_t* out, size_t n)> random;
  /** Pairing key as hex, empty = not paired. */
  std::function<std::string()> loadKey;
  std::function<bool(const std::string& key)> saveKey;
  /** Everything this device has kept: key, settings, networks. */
  std::function<void()> erase;
  std::string id, firmware, board;
  bool mic = false;
  /** Start and stop the recording; its samples go to Session::audio. */
  std::function<void(bool on)> record;
  /** Settings as text, kept over a restart and a new firmware. Empty = none yet. */
  std::function<std::string()> loadSettings;
  std::function<void(const std::string& text)> saveSettings;
  /** Missing = no speaker path. Whether a speaker is plugged in the board cannot tell. */
  std::function<void(Sound s, int volume)> play;
  std::function<void()> restart;
  /** Where the Mac listens (MacAddress::text), empty = nowhere. */
  std::function<std::string()> loadAddress;
  std::function<void(const std::string& text)> saveAddress;
  /** Wi-Fi; missing = this device has none. Everything happens in the background, App::wifi gets the result. */
  std::function<void(bool on)> wifiOn;
  std::function<void()> wifiScan;
  /** Keeps the network once it worked. Without a password: a kept or an open one. */
  std::function<void(const std::string& name, const std::string& password)> wifiJoin;
  std::function<void(const std::string& name)> wifiForget;
};

enum class Link { Waiting, Unpaired, Code, Connected };

class Session {
 public:
  /** The key is the same for both ways to the Mac, everything else each has for itself. */
  Session(Platform& p, Way way, std::string& key) : platform_(p), way_(way), key_(key) {}
  void begin();
  void feed(const char* data, size_t n, uint32_t now);
  /** Cable out, or the encrypted connection is gone. */
  void lost();
  void tick(uint32_t now);
  Link link() const { return link_; }
  const std::string& code() const { return code_; }
  bool paired() const { return !key_.empty(); }
  void forgetKey();
  Way way() const { return way_; }
  /** For the encrypted connection, made from the pairing key: who it is, and the shared secret (hex). */
  std::string tlsIdentity() const;
  std::string tlsKey() const;
  /** Signed message to the Mac; does nothing without a connection. */
  void send(const JsonDocument& body);
  /** 16 kHz mono. */
  void audio(const int16_t* samples, size_t n);

  std::function<void(JsonDocument& body)> onMessage;
  std::function<void(Link)> onLink;
  /** Language of the app, also before pairing. */
  std::function<void(bool german)> onLanguage;

 private:
  void line(const std::string& text, uint32_t now);
  void hello(JsonDocument& m);
  void set(Link l);
  void raw(const JsonDocument& m);
  std::string proof(const std::string& key, const char* what) const;
  std::string mac(char dir, uint32_t s, const std::string& b) const;

  Platform& platform_;
  const Way way_;
  std::string& key_;
  Link link_ = Link::Waiting;
  std::string line_, nh_, nd_, session_, code_;
  bool skipping_ = false;
  uint32_t sent_ = 0, seen_ = 0, lastSeen_ = 0, codeAt_ = 0;
};
}  // namespace buddy
