#include "wlan.h"

#include <algorithm>

namespace buddy {
int barsOf(int rssi) { return rssi >= -55 ? 4 : rssi >= -67 ? 3 : rssi >= -76 ? 2 : 1; }

bool readableName(const std::string& s) {
  if (s.empty() || s.size() > 32) return false;
  for (size_t i = 0; i < s.size();) {
    const uint8_t a = s[i];
    const size_t n = a < 0x80 ? 1 : (a & 0xE0) == 0xC0 ? 2 : (a & 0xF0) == 0xE0 ? 3 : (a & 0xF8) == 0xF0 ? 4 : 0;
    if (!n || a < 0x20 || a == 0x7F || i + n > s.size()) return false;
    for (size_t k = 1; k < n; k++)
      if ((uint8_t(s[i + k]) & 0xC0) != 0x80) return false;
    i += n;
  }
  return true;
}

std::string Wifi::text() const {
  static constexpr const char* names[] = {"off", "idle", "joining", "online"};
  JsonDocument m;
  m["t"] = "wifi";
  m["st"] = names[radio];
  if (!name.empty()) m["n"] = name;
  if (bars) m["q"] = bars;
  if (!problem.empty()) m["why"] = problem;
  m["scan"] = scanning;
  JsonArray list = m["list"].to<JsonArray>();
  for (const auto& w : networks) {
    if (list.size() == 20) break;
    JsonObject o = list.add<JsonObject>();
    o["n"] = w.name;
    o["q"] = w.bars;
    o["open"] = w.open;
    o["kept"] = w.kept;
  }
  std::string out;
  serializeJson(m, out);
  return out;
}

void MacAddress::read(JsonObjectConst o) {
  *this = MacAddress();
  const std::string name = o["host"] | "";
  const int at = o["port"] | 0;
  const auto plain = [](char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-'; };
  if (at < 1024 || at > 65535 || name.size() > 63 || !std::all_of(name.begin(), name.end(), plain)) return;
  for (JsonVariantConst v : o["ips"].as<JsonArrayConst>()) {
    const std::string ip = v | "";
    const bool ok = ip.size() >= 7 && ip.size() <= 15 && std::count(ip.begin(), ip.end(), '.') == 3 && std::all_of(ip.begin(), ip.end(), [](char c) { return c == '.' || (c >= '0' && c <= '9'); });
    if (ok && ips.size() < 3) ips.push_back(ip);
  }
  host = name;
  port = at;
}

std::string MacAddress::text() const {
  if (!known()) return "";
  JsonDocument o;
  o["host"] = host;
  o["port"] = port;
  for (const auto& ip : ips) o["ips"].add(ip);
  std::string out;
  serializeJson(o, out);
  return out;
}
}  // namespace buddy
