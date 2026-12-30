#include "settings.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>

namespace buddy {
namespace {
bool take(JsonVariantConst v, bool& to) {
  if (!v.is<bool>() || v.as<bool>() == to) return false;
  to = v;
  return true;
}
bool take(JsonVariantConst v, int& to, int low, int high) {
  if (!v.is<int>() || v.as<int>() < low || v.as<int>() > high || v.as<int>() == to) return false;
  to = v;
  return true;
}
constexpr const char* kLanguages[] = {"mac", "de", "en"};
}  // namespace

bool Settings::apply(JsonObjectConst o) {
  bool changed = take(o["vol"], volume, 0, 100);
  changed |= take(o["mute"], mute);
  changed |= take(o["tq"], question);
  changed |= take(o["td"], done);
  changed |= take(o["te"], error);
  changed |= take(o["quiet"], quiet);
  changed |= take(o["qf"], quietFrom, 0, 47);
  changed |= take(o["qt"], quietTo, 0, 47);
  changed |= take(o["bright"], bright, 10, 100);
  if (std::find(std::begin(kOffChoices), std::end(kOffChoices), o["off"] | -1) != std::end(kOffChoices)) changed |= take(o["off"], off, 0, 30);
  changed |= take(o["cable"], cable);
  changed |= take(o["wifi"], wifi);
  for (int i = 0; i < 3; i++)
    if (o["lang"] == kLanguages[i] && int(language) != i) {
      language = Language(i);
      changed = true;
    }
  return changed;
}

void Settings::write(JsonDocument& o) const {
  o["vol"] = volume;
  o["mute"] = mute;
  o["tq"] = question;
  o["td"] = done;
  o["te"] = error;
  o["quiet"] = quiet;
  o["qf"] = quietFrom;
  o["qt"] = quietTo;
  o["bright"] = bright;
  o["off"] = off;
  o["cable"] = cable;
  o["wifi"] = wifi;
  o["lang"] = kLanguages[int(language)];
}

std::string Settings::text() const {
  JsonDocument o;
  write(o);
  std::string out;
  serializeJson(o, out);
  return out;
}

Settings Settings::from(const std::string& text) {
  Settings s;
  JsonDocument o;
  if (!text.empty() && deserializeJson(o, text) == DeserializationError::Ok) s.apply(o.as<JsonObjectConst>());
  return s;
}

bool Settings::quietAt(const std::string& time) const {
  if (!quiet || quietFrom == quietTo) return false;
  // Rather no sound than one at night
  if (time.size() != 5 || time[2] != ':') return true;
  const int now = std::atoi(time.c_str()) * 60 + std::atoi(time.c_str() + 3), from = quietFrom * 30, to = quietTo * 30;
  return from < to ? now >= from && now < to : now >= from || now < to;
}

bool Settings::sounds(Sound s) const {
  if (mute || volume == 0) return false;
  return s == Sound::Question ? question : s == Sound::Done ? done : s == Sound::Error ? error : true;
}

std::vector<int16_t> tone(Sound s, int volume) {
  struct Note {
    float hz;
    int at, ms;
  };
  // Question: two steps up. Done: a short run up. Error: two low steps down
  static const std::vector<Note> notes[] = {
      {{587.33f, 0, 420}, {880.00f, 150, 620}},
      {{523.25f, 0, 260}, {659.26f, 90, 260}, {783.99f, 180, 520}},
      {{392.00f, 0, 380}, {293.66f, 190, 560}},
      {{587.33f, 0, 420}, {880.00f, 150, 620}},
  };
  const auto& list = notes[int(s)];
  int ms = 0;
  for (const Note& n : list) ms = std::max(ms, n.at + n.ms);
  std::vector<float> sum(size_t(kToneRate) * ms / 1000);
  for (const Note& n : list) {
    const int first = kToneRate * n.at / 1000, total = kToneRate * n.ms / 1000;
    for (int i = 0; i < total; i++) {
      const float t = float(i) / kToneRate, x = float(i) / total, w = 6.2831853f * n.hz * t;
      // Soft start of 8 ms, then it fades like a small bell; the last part goes to zero so that nothing clicks
      const float level = std::min(1.0f, t / 0.008f) * std::exp(-5.0f * x) * std::min(1.0f, (1 - x) * 12);
      sum[first + i] += level * (std::sin(w) + 0.28f * std::sin(2 * w) * std::exp(-6.0f * x));
    }
  }
  // Ears hear steps, not amplitudes: squared
  const float v = std::clamp(volume, 0, 100) / 100.0f, gain = v * v * 15000;
  std::vector<int16_t> out(sum.size());
  std::transform(sum.begin(), sum.end(), out.begin(), [&](float a) { return int16_t(std::clamp(a * gain, -32000.0f, 32000.0f)); });
  return out;
}

void Battery::add(int millivolts, bool usb) {
  // The voltage jumps when the cable goes in or out: start over instead of creeping there
  const bool fresh = !known_ || usb != usb_ || std::abs(millivolts - volts_) > 700;
  volts_ = fresh ? float(millivolts) : volts_ * 0.9f + millivolts * 0.1f;
  known_ = true;
  usb_ = usb;
  // Typical curve of a lithium cell without load; an estimate, no measurement of the charge
  static const struct {
    int mv, percent;
  } curve[] = {{3300, 0}, {3500, 5}, {3620, 12}, {3700, 25}, {3760, 40}, {3830, 55}, {3920, 70}, {4020, 84}, {4100, 94}, {4170, 100}};
  int p = 100;
  for (size_t i = 0; i < std::size(curve); i++)
    if (volts_ < curve[i].mv) {
      p = i == 0 ? 0 : int(curve[i - 1].percent + (volts_ - curve[i - 1].mv) * (curve[i].percent - curve[i - 1].percent) / (curve[i].mv - curve[i - 1].mv) + 0.5f);
      break;
    }
  if (fresh || shown_ < 0 || std::abs(p - shown_) >= 2) shown_ = p;
}
}  // namespace buddy
