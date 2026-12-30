// Pages for the Wi-Fi: networks, one network, password on the keyboard of the display.
#include "app.h"
#include "palette.h"

namespace buddy {
namespace {
/** Keys of the keyboard: a character is its own code, the others lie below the first printable one. */
enum Key { kShift = 1, kLayer, kDelete, kEnter, kSpace = ' ' };
constexpr int kKeyH = 46;
}  // namespace

std::string App::problemText() const {
  const std::string& p = wifi_.problem;
  if (p == "password") return tr("Das Passwort stimmt nicht.", "The password is wrong.");
  if (p == "missing") return tr("Dieses Netz ist gerade nicht in der Nähe.", "This network is not around right now.");
  if (p == "address") return tr("Das Netz gibt keine Adresse heraus.", "The network does not hand out an address.");
  if (p == "failed") return tr("Das Verbinden hat nicht geklappt.", "Connecting did not work.");
  if (p == "mac") return tr("Mac nicht gefunden. Ist er im selben WLAN? Manche Netze trennen Geräte voneinander.", "Mac not found. Is it in the same Wi-Fi? Some networks keep devices apart.");
  if (p == "closed") return std::string(kProduct) + tr(" ist am Mac nicht offen, oder „Kabellos“ ist dort aus.", " is not open on the Mac, or “Wireless” is off there.");
  if (p == "apart") return tr("Der Mac antwortet nicht. Das Netz trennt Geräte voneinander, oder die Firewall am Mac blockt.", "The Mac does not answer. The network keeps devices apart, or the firewall of the Mac blocks it.");
  if (p == "key") return tr("Der Mac kennt dieses Gerät nicht mehr. Bitte am Kabel neu koppeln.", "The Mac no longer knows this device. Please pair it again with the cable.");
  return "";
}

std::string App::wifiText() const {
  if (!settings_.wifi) return tr("aus", "off");
  if (wifi_.radio == Wifi::Online) return wifi_.name;
  return wifi_.radio == Wifi::Joining ? tr("verbindet …", "connecting …") : tr("kein Netz", "no network");
}

std::vector<App::Item> App::wifiItems() const {
  std::vector<Item> list;
  if (page_ == Page::Network) {
    const auto at = std::find_if(wifi_.networks.begin(), wifi_.networks.end(), [&](const Network& n) { return n.name == chosen_; });
    const bool here = wifi_.name == chosen_ && wifi_.radio == Wifi::Online;
    const int bars = here ? wifi_.bars : at == wifi_.networks.end() ? 0 : at->bars;
    list.push_back({Item::Info, 0, tr("Signal", "Signal"), bars ? "" : tr("nicht in der Nähe", "not around"), false, bars});
    list.push_back({Item::Info, 0, "Status", here ? tr("verbunden", "connected") : wifi_.name == chosen_ && wifi_.radio == Wifi::Joining ? tr("verbindet …", "connecting …") : tr("gespeichert", "kept")});
    if (!here && bars) list.push_back({Item::Act, kJoin, tr("Verbinden", "Connect"), ""});
    list.push_back({Item::Act, kForgetNetwork, tr("Dieses Netz vergessen", "Forget this network"), ""});
    return list;
  }
  list.push_back({Item::Toggle, kWifi, tr("WLAN", "Wi-Fi"), "", settings_.wifi});
  if (!settings_.wifi) {
    list.push_back({Item::Note, 0, tr("Damit läuft der Buddy ohne Kabel im selben WLAN wie dein Mac. Nur Netze mit 2,4 GHz.", "With it the buddy runs without a cable in the same Wi-Fi as your Mac. Only 2.4 GHz networks."), ""});
    return list;
  }
  if (!wifi_.problem.empty()) list.push_back({Item::Note, 0, problemText(), ""});
  else if (session().paired() && !address_.known()) list.push_back({Item::Note, 0, std::string(tr("Schalte „Kabellos“ noch in ", "Also switch on “Wireless” in ")) + kProduct + tr(" ein: Einstellungen, Geräte.", ": Settings, Devices."), ""});
  for (size_t i = 0; i < wifi_.networks.size(); i++) {
    const Network& n = wifi_.networks[i];
    const bool here = n.name == wifi_.name;
    const std::string value = here && wifi_.radio == Wifi::Online ? tr("verbunden", "connected") : here && wifi_.radio == Wifi::Joining ? "…" : n.kept ? tr("gespeichert", "kept") : n.open ? tr("offen", "open") : "";
    list.push_back({Item::Net, kNetwork + int(i), n.name, value, here && wifi_.radio == Wifi::Online, here && wifi_.radio == Wifi::Online ? wifi_.bars : n.bars});
  }
  list.push_back({Item::Act, kScan, wifi_.scanning ? tr("Sucht …", "Searching …") : tr("Neu suchen", "Search again"), ""});
  return list;
}

void App::wifi(const Wifi& w, uint32_t now) {
  now_ = now;
  const std::string text = w.text();
  if (text == wifiSent_ && w.problem == wifi_.problem) return;
  // The rows move: a finger on one of them meant another network
  if (pressed_ >= kSetting + kNetwork * kParts && page_ == Page::Wifi) pressed_ = kNone;
  wifi_ = w;
  wifiSent_ = text;
  if (page_ == Page::Wifi || page_ == Page::Network || page_ == Page::Menu || page_ == Page::Device || session().link() != Link::Connected) dirty_ = true;
  reportWifi();
}

void App::reportWifi() {
  if (!platform_.wifiJoin || wifiSent_.empty()) return;
  JsonDocument m;
  if (deserializeJson(m, wifiSent_) == DeserializationError::Ok) session().send(m);
}

/** Overwrites it: what was typed does not stay in the memory. */
void App::wipeTyped() {
  std::fill(typed_.begin(), typed_.end(), '\0');
  typed_.clear();
  layer_ = 0;
}

void App::tapWifi(int what) {
  if (what >= kNetwork) {
    const size_t i = what - kNetwork;
    if (i >= wifi_.networks.size()) return;
    const Network& n = wifi_.networks[i];
    chosen_ = n.name;
    if (n.kept) return open(Page::Network);
    if (!n.open) return open(Page::Keys);
    platform_.wifiJoin(chosen_, "");
    return;
  }
  switch (what) {
    case kScan:
      if (platform_.wifiScan) platform_.wifiScan();
      return;
    case kJoin:
      platform_.wifiJoin(chosen_, "");
      return open(Page::Wifi);
    case kForgetNetwork:
      if (now_ - pageAt_ < 700) return;
      platform_.wifiForget(chosen_);
      return open(Page::Wifi);
  }
}

void App::tapKey(int key) {
  dirty_ = true;
  switch (key) {
    case kShift:
      layer_ ^= 1;
      return;
    case kLayer:
      layer_ = layer_ < 2 ? 2 : 0;
      return;
    case kDelete:
      if (!typed_.empty()) typed_.back() = '\0', typed_.pop_back();
      return;
    case kEnter:
      if (typed_.size() < 8) return;
      platform_.wifiJoin(chosen_, typed_);
      return open(Page::Wifi);
    default:
      if (key < ' ' || key > '~' || typed_.size() >= 63) return;
      typed_ += char(key);
      if (layer_ == 1) layer_ = 0;
  }
}

void App::drawBars(float right, float mid, int bars) {
  for (int i = 0; i < 4; i++) c_.roundRect(right - 18 + i * 5, mid + 6 - (4 + i * 3), 3.4f, 4 + i * 3, 1, i < bars ? kText : kLaptopEdge);
}

void App::drawKeys() {
  // Dots only: whoever looks over the shoulder sees no more than how many
  c_.text(font_small, 18, 42, Canvas::fit(font_small, chosen_, W - 36), kMuted);
  const int y0 = H - 4 * kKeyH - 2, field = 60;
  c_.roundRect(10, field, W - 20, 30, 8, kSurface);
  const int dots = std::min(int(typed_.size()), 24);
  for (int i = 0; i < dots; i++) c_.circle(22 + i * 8.4f, field + 15, 2.6f, kText);
  c_.rect(22 + dots * 8 + dots * 2 / 5, field + 8, 1, 14, kAccentText);
  const std::string count = std::to_string(typed_.size());
  if (typed_.size() < 8) c_.text(font_small, 18, field + 33, tr("mindestens 8 Zeichen", "at least 8 characters"), kMuted);
  c_.text(font_small, W - 18 - Canvas::width(font_small, count), field + 33, count, kMuted);

  const bool qwertz = german();
  const std::string rows[4][3] = {{qwertz ? "qwertzuiop" : "qwertyuiop", "asdfghjkl", qwertz ? "yxcvbnm" : "zxcvbnm"},
                                  {qwertz ? "QWERTZUIOP" : "QWERTYUIOP", "ASDFGHJKL", qwertz ? "YXCVBNM" : "ZXCVBNM"},
                                  {"1234567890", "-_.,:;!?@#", "+*/=&%$"},
                                  {"()[]{}<>|~", "\"'`^\\", ""}};
  const auto key = [&](float x, float y, float w, int code, const std::string& label, Color fill, Color ink) {
    const int id = kSetting + (kKey + code) * kParts;
    const bool down = pressed_ == id;
    c_.roundRect(x + 1.5f, y + 2, w - 3, kKeyH - 5, 6, down ? kAccent : fill);
    c_.centered(font_strong, int(x + w / 2), int(y + kKeyH / 2 - Canvas::lineHeight(font_strong) / 2), label, down ? kWhite : ink);
    hit(x, y, w, kKeyH, id);
  };
  for (int r = 0; r < 3; r++) {
    const std::string& row = rows[layer_][r];
    float x = (W - row.size() * 24.0f) / 2;
    for (const char ch : row) key(x, y0 + r * kKeyH, 24, ch, std::string(1, ch), kRaised, kText), x += 24;
  }
  const float y3 = y0 + 2 * kKeyH, y4 = y0 + 3 * kKeyH;
  key(0, y3, 36, kShift, layer_ == 0 ? "Aa" : layer_ == 1 ? "aA" : layer_ == 2 ? "[{" : "123", kLine, kText);
  key(W - 36, y3, 36, kDelete, "", kLine, kText);
  const Color ink = pressed_ == int(kSetting) + (int(kKey) + int(kDelete)) * kParts ? kWhite : kText;
  chevronBack(W - 21, y3 + kKeyH / 2 - 1, ink);
  c_.taper(W - 23, y3 + kKeyH / 2 - 1, 1.5f, W - 11, y3 + kKeyH / 2 - 1, 1.5f, ink);
  key(0, y4, 50, kLayer, layer_ < 2 ? "123" : "abc", kLine, kText);
  key(50, y4, 110, kSpace, tr("Leerzeichen", "Space"), kRaised, kMuted);
  const bool ready = typed_.size() >= 8;
  key(160, y4, 80, kEnter, tr("Fertig", "Done"), ready ? kAccent : kLine, ready ? kWhite : kMuted);

  // The finger covers the key: show it above
  const int code = (pressed_ - kSetting) / kParts - kKey;
  if (pressed_ >= kSetting && code > ' ' && code <= '~')
    for (const auto& h : hits_)
      if (h.id == pressed_) {
        const float x = std::clamp(h.x + h.w / 2 - 19, 2.0f, float(W - 40));
        c_.roundRect(x, h.y - 40, 38, 38, 8, kAccent);
        c_.centered(font_title, int(x + 19), int(h.y - 40 + 19 - Canvas::lineHeight(font_title) / 2), std::string(1, char(code)), kWhite);
        break;
      }
}
}  // namespace buddy
