#include "session.h"

#include "crypto.h"

namespace buddy {
void Session::begin() {
  JsonDocument m;
  m["t"] = "boot";
  raw(m);
}

void Session::raw(const JsonDocument& m) {
  std::string out;
  serializeJson(m, out);
  platform_.write(out + "\n", way_);
}

void Session::set(Link l) {
  if (l != Link::Code) code_.clear();
  if (l != Link::Connected) session_.clear();
  if (link_ == l) return;
  link_ = l;
  if (onLink) onLink(l);
}

std::string Session::proof(const std::string& key, const char* what) const { return hmacHex(key, std::string(what) + "|" + nh_ + "|" + nd_); }

std::string Session::mac(char dir, uint32_t s, const std::string& b) const { return hmacHex(session_, std::string(1, dir) + "|" + std::to_string(s) + "|" + b).substr(0, 32); }

void Session::feed(const char* data, size_t n, uint32_t now) {
  for (size_t i = 0; i < n; i++) {
    if (data[i] == '\n') {
      if (!skipping_ && !line_.empty()) line(line_, now);
      line_.clear();
      skipping_ = false;
    } else if (!skipping_) {
      line_ += data[i];
      if (line_.size() > kMaxLine) {
        line_.clear();
        skipping_ = true;
      }
    }
  }
}

void Session::lost() {
  line_.clear();
  skipping_ = false;
  // Whatever still arrives needs a new hello first
  nh_.clear();
  set(Link::Waiting);
}

std::string Session::tlsIdentity() const { return key_.empty() ? "" : hmacHex(unhex(key_), "tls-id").substr(0, 32); }
std::string Session::tlsKey() const { return key_.empty() ? "" : hmacHex(unhex(key_), "tls-psk"); }

void Session::hello(JsonDocument& m) {
  const char* nh = m["nh"];
  if (!isHex(nh, 32)) return;
  // A new conversation: everything from before is void
  set(Link::Waiting);
  code_.clear();
  nh_ = nh;
  uint8_t r[16];
  platform_.random(r, sizeof r);
  nd_ = toHex(r, sizeof r);
  sent_ = seen_ = 0;
  if (onLanguage && m["lang"].is<const char*>()) onLanguage(m["lang"] == "de");
  JsonDocument a;
  a["t"] = "hello";
  a["v"] = kProtocol;
  a["id"] = platform_.id;
  a["fw"] = platform_.firmware;
  a["board"] = platform_.board;
  a["paired"] = !key_.empty();
  a["nh"] = nh_;
  a["nd"] = nd_;
  a["p"] = key_.empty() ? "" : proof(unhex(key_), "device");
  a["mic"] = platform_.mic;
  a["icons"] = kIconEdge;
  raw(a);
  set(Link::Unpaired);
}

void Session::line(const std::string& text, uint32_t now) {
  if (text[0] != '{') return;
  JsonDocument m;
  if (deserializeJson(m, text) != DeserializationError::Ok) return;

  if (m["b"].is<const char*>()) {
    if (link_ != Link::Connected || !m["s"].is<uint32_t>() || !m["m"].is<const char*>()) return;
    const uint32_t s = m["s"];
    const std::string b = m["b"];
    if (s <= seen_ || !same(mac('h', s, b), m["m"].as<std::string>())) return;
    seen_ = s;
    lastSeen_ = now;
    JsonDocument body;
    if (deserializeJson(body, b) != DeserializationError::Ok) return;
    if (body["t"] == "ping") {
      JsonDocument pong;
      pong["t"] = "pong";
      return send(pong);
    }
    if (body["t"] == "unpair") {
      return forgetKey();
    }
    if (onMessage) onMessage(body);
    return;
  }

  const std::string t = m["t"] | "";
  if (t == "hello") {
    if ((m["v"] | 0) <= 0) return;
    // Without a cable only for a Mac that is already paired
    if (way_ == Way::Cable || !key_.empty()) hello(m);
  } else if (nh_.empty() || link_ == Link::Connected) {
    return;
  } else if (t == "auth" && !key_.empty()) {
    if (!same(proof(unhex(key_), "host"), m["p"] | "")) return;
    session_ = unhex(proof(unhex(key_), "session"));
    lastSeen_ = now;
    link_ = Link::Waiting;
    set(Link::Connected);
  } else if (way_ == Way::Air) {
    // Pairing only with the cable
    return;
  } else if (t == "pair" && !key_.empty()) {
    // It belongs to a Mac. Another one only after a reset on the display
    JsonDocument a;
    a["t"] = "pair_no";
    raw(a);
  } else if (t == "pair") {
    // The Mac asks for a code: only the display knows it, the Mac gets a commitment to it
    uint32_t v;
    do platform_.random(reinterpret_cast<uint8_t*>(&v), sizeof v);
    while (v >= 4294000000u);
    std::string digits = std::to_string(v % 1000000);
    code_ = std::string(6 - digits.size(), '0') + digits;
    codeAt_ = now;
    JsonDocument a;
    a["t"] = "pair_code";
    a["c"] = proof(code_, "code");
    raw(a);
    const std::string keep = code_;
    set(Link::Code);
    code_ = keep;
  } else if (t == "pair_stop") {
    set(Link::Unpaired);
  } else if (t == "pair_key" && link_ == Link::Code) {
    const char* k = m["k"];
    const bool ok = isHex(k, 64) && same(hmacHex(code_, "key|" + nh_ + "|" + nd_ + "|" + k), m["p"] | "");
    // One try per code
    if (!ok || !platform_.saveKey(k)) return set(Link::Unpaired);
    key_ = k;
    JsonDocument a;
    a["t"] = "paired";
    a["p"] = proof(unhex(key_), "paired");
    raw(a);
    set(Link::Unpaired);
  }
}

void Session::forgetKey() {
  platform_.saveKey("");
  key_.clear();
  set(Link::Unpaired);
}

void Session::send(const JsonDocument& body) {
  if (link_ != Link::Connected) return;
  std::string b;
  serializeJson(body, b);
  JsonDocument e;
  e["s"] = ++sent_;
  e["b"] = b;
  e["m"] = mac('d', sent_, b);
  raw(e);
}

void Session::audio(const int16_t* samples, size_t n) {
  JsonDocument m;
  m["t"] = "audio";
  m["d"] = base64(reinterpret_cast<const uint8_t*>(samples), n * 2);
  send(m);
}

void Session::tick(uint32_t now) {
  if (link_ == Link::Code && now - codeAt_ > kCodeMs) set(Link::Unpaired);
  if (link_ == Link::Connected && now - lastSeen_ > (way_ == Way::Air ? kAirSilenceMs : kSilenceMs)) {
    set(Link::Waiting);
    begin();
  }
}
}  // namespace buddy
