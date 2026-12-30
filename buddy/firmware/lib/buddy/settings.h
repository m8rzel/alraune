// What the user can set on the display, the tones and the battery. The device keeps the settings; the app on the Mac only shows
// and changes them (buddy/PROTOCOL.md).
#pragma once
#include <ArduinoJson.h>

#include <cstdint>
#include <string>
#include <vector>

namespace buddy {
enum class Sound { Question, Done, Error, Test };
/** The language of the display: the one of the app, or always the same. */
enum class Language { Mac, German, English };

struct Settings {
  int volume = 40;
  bool mute = false;
  /** Tones one by one. Reserved on purpose: only what needs the user makes a sound. */
  bool question = true, done = false, error = true;
  /** Quiet hours in half hours since midnight. */
  bool quiet = true;
  int quietFrom = 44, quietTo = 16;
  int bright = 85;
  /** Minutes until the display goes dark, 0 = never. */
  int off = 10;
  /** Stays on (dimmed) while the cable to the Mac is in. */
  bool cable = true;
  /** Wi-Fi of the device, for use without a cable. */
  bool wifi = false;
  Language language = Language::Mac;

  /** Takes over the valid values among them, ignores the rest. false = nothing changed. */
  bool apply(JsonObjectConst o);
  void write(JsonDocument& o) const;
  /** Text for the memory of the device. Values missing in it (older firmware) keep their default. */
  std::string text() const;
  static Settings from(const std::string& text);

  /** time = "HH:MM" from the Mac, empty = unknown. */
  bool quietAt(const std::string& time) const;
  bool sounds(Sound s) const;
};
/** Choices for the time until the display goes dark, in minutes. */
constexpr int kOffChoices[] = {1, 2, 5, 10, 30, 0};

/** Finished tone, 16 kHz mono. Volume 0 … 100. */
constexpr int kToneRate = 16000;
std::vector<int16_t> tone(Sound s, int volume);

/** Turns single readings of the voltage into something that does not jump. */
class Battery {
 public:
  void add(int millivolts, bool usb);
  /** false until the first reading. */
  bool known() const { return known_; }
  bool present() const { return known_ && volts_ >= kNone; }
  /** Cable to a Mac. The boards cannot tell whether the battery is charging. */
  bool usb() const { return usb_; }
  int millivolts() const { return int(volts_ + 0.5f); }
  /** -1 = unknown: no battery, or the cable is in and the charger lifts the voltage. */
  int percent() const { return present() && !usb_ ? shown_ : -1; }

 private:
  static constexpr float kNone = 2500;
  float volts_ = 0;
  int shown_ = -1;
  bool known_ = false, usb_ = true;
};
}  // namespace buddy
