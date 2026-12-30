// What the display knows about the Wi-Fi: the networks around, the kept ones, and where the Mac can be reached. Passwords never
// come here from the memory of the device; a new one only passes through on its way there.
#pragma once
#include <ArduinoJson.h>

#include <cstdint>
#include <string>
#include <vector>

namespace buddy {
struct Network {
  std::string name;
  /** 1 … 4 bars, 0 = not around right now. */
  int bars = 0;
  bool open = false, kept = false;
};

struct Wifi {
  enum Radio { Off, Idle, Joining, Online } radio = Off;
  /** Network it is in or joining. */
  std::string name;
  int bars = 0;
  /** Why it does not work: password, missing (network not around), address (none given), failed. With the
   *  network fine: mac (its name is not found), closed (nobody listens there), apart (no answer at all), key (not accepted). */
  std::string problem;
  bool scanning = false;
  /** Networks around, strongest first, then the kept ones that are not around. */
  std::vector<Network> networks;

  std::string text() const;
};
int barsOf(int rssi);
/** Names go onto the display and to the Mac: only valid UTF-8 without control characters. */
bool readableName(const std::string& name);

/** Where the Mac listens in the home network. Comes from the Mac itself over the proven connection. */
struct MacAddress {
  std::string host;
  int port = 0;
  std::vector<std::string> ips;

  bool known() const { return port > 0; }
  /** Everything or nothing; an empty message takes it back. */
  void read(JsonObjectConst o);
  std::string text() const;
};
}  // namespace buddy
