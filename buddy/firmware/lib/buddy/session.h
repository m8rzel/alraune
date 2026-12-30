// Device side of the protocol (buddy/PROTOCOL.md): handshake, pairing, signed messages. Counterpart of src/main/buddy/session.ts.
#pragma once
#include <ArduinoJson.h>

#include <cstdint>
#include <functional>
#include <string>

#include "settings.h"

namespace buddy {
constexpr int kProtocol = 1;
constexpr size_t kMaxLine = 6000;
/** Nothing valid from the Mac for this long: the connection is gone and everything shown is cleared. */
constexpr uint32_t kSilenceMs = 40000;
constexpr uint32_t kCodeMs = 120000;
/** Edge of a project icon in pixels; the Mac sends them in exactly this size. */
constexpr int kIconEdge = BUDDY_WIDTH * 32 / 240;

/** What differs between board and simulator. */
struct Platform {
  std::function<void(const std::string& line)> write;
  std::function<void(uint8_t* out, size_t n)> random;
  /** Pairing key as hex, empty = not paired. */
  std::function<std::string()> loadKey;
  std::function<bool(const std::string& key)> saveKey;
  std::string id, firmware, board;
  bool mic = false;
  /** Start and stop the recording; its samples go to Session::audio. */
  std::function<void(bool on)> record;
  /** Settings as text, kept over a restart and a new firmware. Empty = none yet, or forget them. */
  std::function<std::string()> loadSettings;
  std::function<void(const std::string& text)> saveSettings;
  /** Missing = no speaker path. Whether a speaker is plugged in the board cannot tell. */
  std::function<void(Sound s, int volume)> play;
  std::function<void()> restart;
};

enum class Link { Waiting, Unpaired, Code, Connected };

class Session {
 public:
  explicit Session(Platform& p) : platform_(p) {}
  void begin();
  void feed(const char* data, size_t n, uint32_t now);
  void tick(uint32_t now);
  Link link() const { return link_; }
  const std::string& code() const { return code_; }
  bool paired() const { return !key_.empty(); }
  void forgetKey();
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
  Link link_ = Link::Waiting;
  std::string line_, key_, nh_, nd_, session_, code_;
  bool skipping_ = false;
  uint32_t sent_ = 0, seen_ = 0, lastSeen_ = 0, codeAt_ = 0;
};
}  // namespace buddy
