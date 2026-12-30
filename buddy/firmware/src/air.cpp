#include "air.h"

#include <Arduino.h>
#include <ArduinoJson.h>
#include <ESPmDNS.h>
#include <NetworkClientSecure.h>
#include <WiFi.h>

#include <algorithm>
#include <atomic>
#include <mutex>
#include <utility>
#include <vector>

#include "vault.h"

namespace air {
namespace {
using buddy::Network;
using buddy::Wifi;
constexpr size_t kKept = 8, kQueue = 48 * 1024;
constexpr uint32_t kJoinMs = 15000;

struct Entry {
  std::string name, password;
};
struct Target {
  bool wanted = false;
  std::string identity, key;
  buddy::MacAddress address;
};

// Shared with the main loop, under the lock
std::mutex lock;
bool wantOn = false, wantScan = false, wantJoin = false, changed = false, open = false, dropped = false;
Entry joinRequest;
std::vector<std::string> forgets;
Target wanted;
uint32_t targetNumber = 0, connection = 0;
std::string incoming, outgoing;
Wifi shown;

// Only the task
Preferences store;
std::vector<Entry> kept;
std::vector<Network> around;
Wifi now_;
NetworkClientSecure client;
std::atomic<int> reason{0};
std::string lastIp;

using Guard = std::lock_guard<std::mutex>;

void publish() {
  now_.networks.clear();
  for (const Network& n : around) {
    now_.networks.push_back(n);
    now_.networks.back().kept = std::any_of(kept.begin(), kept.end(), [&](const Entry& e) { return e.name == n.name; });
  }
  for (const Entry& e : kept)
    if (std::none_of(around.begin(), around.end(), [&](const Network& n) { return n.name == e.name; })) now_.networks.push_back({e.name, 0, false, true});
  const Guard g(lock);
  shown = now_;
  changed = true;
}

void load() {
  JsonDocument o;
  if (deserializeJson(o, vault::get(store, "networks")) != DeserializationError::Ok) return;
  for (JsonObjectConst e : o.as<JsonArrayConst>()) kept.push_back({e["n"] | "", e["p"] | ""});
}

void save() {
  JsonDocument o;
  JsonArray list = o.to<JsonArray>();
  for (const Entry& e : kept) {
    JsonObject x = list.add<JsonObject>();
    x["n"] = e.name;
    x["p"] = e.password;
  }
  std::string text;
  serializeJson(o, text);
  vault::put(store, "networks", kept.empty() ? "" : text);
}

void forgetNow(const std::string& name) {
  kept.erase(std::remove_if(kept.begin(), kept.end(), [&](const Entry& e) { return e.name == name; }), kept.end());
  save();
  if (now_.name == name) {
    WiFi.disconnect();
    now_.radio = Wifi::Idle;
    now_.name.clear();
    now_.bars = 0;
  }
}

/** Something from the main loop is waiting that ends whatever the task does right now. */
bool interrupted() {
  const Guard g(lock);
  return !wantOn || wantJoin;
}

void search() {
  now_.scanning = true;
  publish();
  const int n = WiFi.scanNetworks();
  around.clear();
  for (int i = 0; i < n; i++) {
    const std::string name = WiFi.SSID(i).c_str();
    const auto kind = WiFi.encryptionType(i);
    // Networks with user names and certificates cannot be joined from here
    if (!buddy::readableName(name) || kind == WIFI_AUTH_WPA2_ENTERPRISE || kind == WIFI_AUTH_WPA3_ENT_192) continue;
    const int bars = buddy::barsOf(WiFi.RSSI(i));
    const auto same = std::find_if(around.begin(), around.end(), [&](const Network& w) { return w.name == name; });
    if (same == around.end()) around.push_back({name, bars, kind == WIFI_AUTH_OPEN});
    // Same name, but not open everywhere: treat it as one with a password, somebody may be posing as it
    else same->bars = std::max(same->bars, bars), same->open = same->open && kind == WIFI_AUTH_OPEN;
  }
  WiFi.scanDelete();
  std::stable_sort(around.begin(), around.end(), [](const Network& a, const Network& b) { return a.bars > b.bars; });
  // The display shows the strongest; a kept one must not get lost behind them
  size_t shownAs = 0;
  around.erase(std::remove_if(around.begin(), around.end(), [&](const Network& w) {
    return shownAs++ >= 12 && std::none_of(kept.begin(), kept.end(), [&](const Entry& e) { return e.name == w.name; });
  }), around.end());
  now_.scanning = false;
  publish();
}

const char* problemOf(int r) {
  switch (r) {
    case WIFI_REASON_AUTH_EXPIRE:
    case WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT:
    case WIFI_REASON_HANDSHAKE_TIMEOUT:
    case WIFI_REASON_AUTH_FAIL:
    case WIFI_REASON_MIC_FAILURE:
      return "password";
    case WIFI_REASON_NO_AP_FOUND:
      return "missing";
  }
  return "failed";
}

bool tryJoin(const Entry& e) {
  now_.radio = Wifi::Joining;
  now_.name = e.name;
  now_.bars = 0;
  now_.problem.clear();
  publish();
  // The first handshake sometimes fails for no reason: a password only counts as wrong the second time
  for (int round = 0; round < 2; round++) {
    WiFi.disconnect();
    delay(100);
    reason = 0;
    WiFi.begin(e.name.c_str(), e.password.empty() ? nullptr : e.password.c_str());
    const uint32_t from = millis();
    while (WiFi.status() != WL_CONNECTED && !reason && millis() - from < kJoinMs) {
      if (interrupted()) break;
      delay(50);
    }
    if (WiFi.status() == WL_CONNECTED) {
      now_.radio = Wifi::Online;
      now_.bars = buddy::barsOf(WiFi.RSSI());
      publish();
      return true;
    }
    if (interrupted()) break;
  }
  now_.problem = reason ? problemOf(reason) : "address";
  WiFi.disconnect();
  now_.radio = Wifi::Idle;
  now_.name.clear();
  publish();
  return false;
}

/** Why there is no connection although the network is fine. */
const char* whyNot(const IPAddress& ip, int port) {
  NetworkClient plain;
  const uint32_t from = millis();
  if (plain.connect(ip, port, 3000)) {
    plain.stop();
    return "key";
  }
  // Refused comes back at once, nothing at all takes the whole time
  return millis() - from < 2500 ? "closed" : "apart";
}

bool dial(const Target& t) {
  std::vector<std::string> ips;
  const auto add = [&](const std::string& ip) {
    if (!ip.empty() && std::find(ips.begin(), ips.end(), ip) == ips.end()) ips.push_back(ip);
  };
  // The name first: it follows the Mac to any new address
  const IPAddress found = t.address.host.empty() ? IPAddress() : MDNS.queryHost(t.address.host.c_str(), 2000);
  const bool named = found != IPAddress();
  if (named) add(found.toString().c_str());
  add(lastIp);
  for (const auto& ip : t.address.ips) add(ip);
  const char* why = "mac";
  for (const auto& ip : ips) {
    if (interrupted()) return false;
    IPAddress to;
    if (!to.fromString(ip.c_str())) continue;
    client.setPreSharedKey(t.identity.c_str(), t.key.c_str());
    client.setTimeout(4000);
    client.setHandshakeTimeout(8);
    // With a shared secret connect() alone returns before the handshake: only after it we know who is there
    client.setPlainStart();
    if (client.connect(to, t.address.port) && client.startTLS()) {
      lastIp = ip;
      return true;
    }
    client.stop();
    // Only what the current address says counts; old ones may belong to someone else by now
    if (named && ip == ips.front()) why = whyNot(to, t.address.port);
  }
  now_.problem = why;
  publish();
  return false;
}

void hangUp() {
  client.stop();
  const Guard g(lock);
  if (!open) return;
  open = false;
  dropped = false;
  connection++;
  incoming.clear();
  outgoing.clear();
}

/** One round on the open connection. false = it is over. */
bool pump() {
  static uint8_t buffer[2048];
  std::string out;
  {
    const Guard g(lock);
    if (dropped) return false;
    out.swap(outgoing);
  }
  for (size_t at = 0; at < out.size();) {
    const size_t n = client.write(reinterpret_cast<const uint8_t*>(out.data()) + at, std::min<size_t>(out.size() - at, 4096));
    if (!n) return false;
    at += n;
  }
  bool idle = out.empty();
  while (client.available() > 0) {
    const int n = client.read(buffer, sizeof buffer);
    if (n <= 0) break;
    idle = false;
    const Guard g(lock);
    if (incoming.size() + n > kQueue) return false;
    incoming.append(reinterpret_cast<char*>(buffer), n);
  }
  if (idle) delay(8);
  return client.connected();
}

/** Hanging up on our own: what is still waiting goes out first, for example that the device was reset. */
void farewell() {
  bool isOpen;
  {
    const Guard g(lock);
    isOpen = open;
  }
  if (isOpen) pump();
}

void task(void*) {
  bool radio = false;
  uint32_t nextJoin = millis(), joinWait = 5000, nextDial = millis(), dialWait = 3000, signalAt = 0, seenTarget = 0;
  Target t;
  store.begin("buddy-wifi", false);
  load();
  WiFi.onEvent([](arduino_event_id_t, arduino_event_info_t info) {
    // Leaving on our own is not a problem of the network
    if (info.wifi_sta_disconnected.reason != WIFI_REASON_ASSOC_LEAVE) reason = info.wifi_sta_disconnected.reason;
  }, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  for (;;) {
    bool on, scan, join;
    Entry request;
    std::vector<std::string> gone;
    {
      const Guard g(lock);
      on = wantOn;
      scan = std::exchange(wantScan, false);
      join = on && std::exchange(wantJoin, false);
      if (join) std::swap(request, joinRequest);
      gone.swap(forgets);
      if (seenTarget != targetNumber) {
        seenTarget = targetNumber;
        t = wanted;
        nextDial = millis();
        dialWait = 3000;
      }
    }
    for (const auto& name : gone) forgetNow(name);
    if (!gone.empty()) {
      nextJoin = millis();
      joinWait = 5000;
      publish();
    }
    if (!on) {
      if (radio) {
        farewell();
        hangUp();
        WiFi.disconnect(true);
        WiFi.mode(WIFI_OFF);
        radio = false;
        now_ = Wifi();
        publish();
      }
      delay(100);
      continue;
    }
    if (!radio) {
      // Never let the library keep a password by itself, it would do so in plain text
      WiFi.persistent(false);
      WiFi.mode(WIFI_STA);
      WiFi.setAutoReconnect(false);
      WiFi.setSleep(WIFI_PS_MIN_MODEM);
      MDNS.begin("desk-buddy");
      radio = true;
      now_ = Wifi();
      now_.radio = Wifi::Idle;
      nextJoin = millis();
      publish();
    }
    if (join) {
      hangUp();
      const auto known = std::find_if(kept.begin(), kept.end(), [&](const Entry& e) { return e.name == request.name; });
      const bool fresh = !request.password.empty() || known == kept.end();
      if (!fresh) request.password = known->password;
      if (tryJoin(request) && fresh) {
        if (known != kept.end()) kept.erase(known);
        kept.insert(kept.begin(), request);
        if (kept.size() > kKept) kept.resize(kKept);
        save();
        publish();
      }
      // A failed try must not throw out the message at once
      nextJoin = millis() + 15000;
      nextDial = millis();
      continue;
    }
    if (scan) search();
    const bool online = WiFi.status() == WL_CONNECTED;
    if (!online) {
      hangUp();
      if (now_.radio == Wifi::Online) {
        now_.radio = Wifi::Idle;
        now_.name.clear();
        now_.bars = 0;
        now_.problem.clear();
        nextJoin = millis();
        joinWait = 5000;
        publish();
      }
      if (int32_t(millis() - nextJoin) >= 0 && !kept.empty()) {
        search();
        for (const Network& n : std::vector<Network>(around)) {
          const auto e = std::find_if(kept.begin(), kept.end(), [&](const Entry& k) { return k.name == n.name; });
          if (e == kept.end() || interrupted()) continue;
          if (tryJoin(Entry(*e))) break;
        }
        // Searching costs battery: less and less often, at most once a minute
        nextJoin = millis() + joinWait;
        joinWait = std::min<uint32_t>(joinWait * 2, 60000);
        nextDial = millis();
      }
      delay(50);
      continue;
    }
    if (millis() - signalAt > 5000) {
      signalAt = millis();
      const int bars = buddy::barsOf(WiFi.RSSI());
      if (bars != now_.bars) {
        now_.bars = bars;
        publish();
      }
    }
    bool isOpen;
    {
      const Guard g(lock);
      isOpen = open;
    }
    if (isOpen) {
      bool current;
      {
        const Guard g(lock);
        current = wanted.wanted && seenTarget == targetNumber;
      }
      if (!current) farewell();
      if (!current || !pump()) {
        hangUp();
        nextDial = millis() + 1000;
      }
      continue;
    }
    if (t.wanted && int32_t(millis() - nextDial) >= 0) {
      if (dial(t)) {
        dialWait = 3000;
        now_.problem.clear();
        {
          const Guard g(lock);
          incoming.clear();
          outgoing.clear();
          open = true;
          dropped = false;
          connection++;
        }
        publish();
        continue;
      }
      nextDial = millis() + dialWait;
      dialWait = std::min<uint32_t>(dialWait * 2, 30000);
    }
    delay(50);
  }
}
}  // namespace

void begin() { xTaskCreatePinnedToCore(task, "air", 12 * 1024, nullptr, 3, nullptr, 0); }

void on(bool value) {
  const Guard g(lock);
  wantOn = value;
}
void scan() {
  const Guard g(lock);
  wantScan = true;
}
void join(const std::string& name, const std::string& password) {
  const Guard g(lock);
  joinRequest = {name, password};
  wantJoin = true;
}
void forget(const std::string& name) {
  const Guard g(lock);
  if (forgets.size() < 20) forgets.push_back(name);
}
void target(bool on, const std::string& identity, const std::string& key, const buddy::MacAddress& address) {
  const Guard g(lock);
  if (on == wanted.wanted && identity == wanted.identity && key == wanted.key && address.text() == wanted.address.text()) return;
  wanted = {on, identity, key, address};
  targetNumber++;
}
bool view(buddy::Wifi& out) {
  const Guard g(lock);
  if (!changed) return false;
  changed = false;
  out = shown;
  return true;
}
Input receive() {
  const Guard g(lock);
  Input in{connection, {}};
  in.data.swap(incoming);
  return in;
}
void send(const std::string& line, uint32_t number) {
  const Guard g(lock);
  if (!open || number != connection) return;
  // The network does not keep up: better a new connection than half a message
  if (outgoing.size() + line.size() > kQueue) dropped = true;
  else outgoing += line;
}
void drop(uint32_t number) {
  const Guard g(lock);
  if (open && number == connection) dropped = true;
}
}  // namespace air
