#include "app.h"

#include "crypto.h"
#include "palette.h"

namespace buddy {
namespace {
/** Room below what fits on the small display (320 units high). */
constexpr int kMore = H - 320;
constexpr int kTabs = H - 50, kHead = 34;
/** Width for the text on a button across the display. */
constexpr int kButtonText = W - 20 - 16;
constexpr uint32_t kHoldMs = 450, kDimMs = 120000;
std::string str(JsonVariantConst v, size_t max = 1200) {
  std::string s = v | "";
  return s.size() > max ? s.substr(0, max) : s;
}
/** Strip of projects: tile, distance from one to the next, top. All icons in memory at once. */
constexpr int kTile = 32, kPitch = 43, kStripY = 42, kSlots = 24;
constexpr size_t kIconPixels = size_t(kIconEdge) * kIconEdge;
/** Colours without any from the Mac: the default colour of a project. */
constexpr Color kTileBg = 0x342123, kTileInk = 0xD89893;

Color color(JsonVariantConst v, Color fallback) {
  const char* s = v | "";
  if (!isHex(s, 6)) return fallback;
  return Color(std::strtoul(s, nullptr, 16));
}
/** Like initials() in src/shared/sidebar-order.ts, for the letters the fonts have. */
std::string initials(const std::string& name) {
  std::vector<std::string> words;
  bool in = false;
  for (size_t i = 0; i < name.size();) {
    const uint8_t a = name[i];
    const size_t n = a < 0x80 ? 1 : a < 0xE0 ? 2 : a < 0xF0 ? 3 : 4;
    std::string c = name.substr(i, n);
    i += n;
    bool letter = false;
    if (n == 1) {
      letter = (a >= '0' && a <= '9') || (a >= 'A' && a <= 'Z') || (a >= 'a' && a <= 'z');
      if (a >= 'a' && a <= 'z') c[0] = char(a - 32);
    } else if (n == 2 && a == 0xC3 && c.size() == 2) {
      const uint8_t b = c[1];
      letter = b != 0x97 && b != 0xB7;
      if (b >= 0xA0 && b != 0xB7 && b != 0xBF) c[1] = char(b - 32);
      if (b == 0x9F) c = "S";
    }
    if (letter && !in) words.push_back("");
    in = letter;
    // One spare byte marks where the first letter ends
    if (letter && words.back().size() < 5) words.back() += c + (words.back().empty() ? "\x01" : "");
  }
  const auto cut = [](const std::string& w) { return w.find('\x01'); };
  if (words.empty()) return "?";
  if (words.size() > 1) return words[0].substr(0, cut(words[0])) + words[1].substr(0, cut(words[1]));
  const std::string rest = words[0].substr(cut(words[0]) + 1);
  return words[0].substr(0, cut(words[0])) + rest.substr(0, rest.empty() ? 0 : uint8_t(rest[0]) < 0x80 ? 1 : 2);
}
Color markColor(char m) { return m == 'w' ? kAmber : m == 'r' ? kGreen : m == 'f' ? kRed : kAccentText; }
}  // namespace

App::App(Platform& p, Canvas& c) : platform_(p), c_(c), cable_(p, Way::Cable, key_), air_(p, Way::Air, key_) {
  for (Session* s : {&cable_, &air_}) {
    // Only the one that is shown counts; the other may be on its way in or out
    s->onMessage = [this, s](JsonDocument& m) {
      if (s == &session()) message(m);
    };
    s->onLink = [this](Link) { link(); };
    s->onLanguage = [this](bool de) {
      german_ = de;
      dirty_ = true;
    };
  }
}

void App::begin(uint32_t now) {
  now_ = start_ = touchedAt_ = wokenAt_ = now;
  if (platform_.loadSettings) settings_ = Settings::from(platform_.loadSettings());
  if (platform_.loadAddress) {
    JsonDocument o;
    if (deserializeJson(o, platform_.loadAddress()) == DeserializationError::Ok) address_.read(o.as<JsonObjectConst>());
  }
  if (platform_.wifiOn) platform_.wifiOn(settings_.wifi);
  key_ = platform_.loadKey();
  if (key_.size() != 64 || unhex(key_).empty()) key_.clear();
  cable_.begin();
}

void App::forget() {
  silence();
  voice_.clear();
  voiceKey_.clear();
  voiceText_.clear();
  voiceName_.clear();
  card_ = Card();
  sentCard_.clear();
  threads_.clear();
  limits_.clear();
  projects_.clear();
  clock_.clear();
  mac_.clear();
  toast_.clear();
  run_ = wait_ = done_ = 0;
  mood_ = "sleep";
  pressed_ = kNone;
  scroll_ = 0;
}

void App::link() {
  const Session* s = &session();
  const Link l = s->link();
  if (l == linkShown_ && s == sessionShown_) return;
  linkShown_ = l;
  sessionShown_ = s;
  // Also between cable and Wi-Fi: cards and handles belong to one connection
  if (l == Link::Connected) forget();
  // Titles and questions do not stay on the display without a connection
  if (l != Link::Connected) forget();
  if (l == Link::Code) page_ = Page::None;
  if (l == Link::Connected) {
    report();
    reportPower();
    reportWifi();
  }
  // A connection that comes and goes does not light up a dark display
  if (l == Link::Code || !asleep(now_)) wokenAt_ = now_;
  dirty_ = true;
}

void App::message(JsonDocument& m) {
  const std::string t = m["t"] | "";
  // Icons arrive in the background: no new picture for them as long as none of them is on it
  if (t != "icon") dirty_ = true;
  if (t == "state") {
    german_ = m["lang"] == "de";
    clock_ = str(m["now"], 5);
    const std::string mood = str(m["mood"], 8);
    if (mood != mood_ && (mood == "wave" || (mood == "cheer" && !asleep(now_)))) wokenAt_ = now_;
    mood_ = mood;
    run_ = m["run"] | 0;
    wait_ = m["wait"] | 0;
    done_ = m["done"] | 0;
    threads_.clear();
    for (JsonObjectConst r : m["threads"].as<JsonArrayConst>()) threads_.push_back({(r["m"] | "d")[0], str(r["t"])});
  } else if (t == "limits") {
    limits_.clear();
    for (JsonObjectConst r : m["rows"].as<JsonArrayConst>()) {
      Account a{str(r["a"], 4), str(r["n"]), str(r["o"], 16), {}};
      for (JsonObjectConst w : r["w"].as<JsonArrayConst>()) a.windows.push_back({str(w["l"]), str(w["at"]), w["left"].is<int>() ? w["left"].as<int>() : -1});
      limits_.push_back(a);
    }
  } else if (t == "projects") {
    projects(m);
  } else if (t == "icon") {
    icon(m);
  } else if (t == "card") {
    Card c;
    c.key = str(m["k"], 16);
    c.permission = m["perm"] | false;
    c.title = str(m["title"]);
    c.text = str(m["text"]);
    c.readOnly = m["ro"] | true;
    c.more = m["more"] | 0;
    for (JsonObjectConst o : m["opts"].as<JsonArrayConst>()) c.options.push_back({str(o["k"], 16), str(o["l"])});
    // Nobody can choose what they cannot read to the end
    if (std::any_of(c.options.begin(), c.options.end(), [](const Named& o) { return Canvas::wrap(font_strong, o.name, kButtonText).size() > 2; })) {
      c.readOnly = true;
      c.options.clear();
    }
    if (c.key != card_.key) {
      // A finger already on the display was meant for something else
      pressed_ = kNone;
      scroll_ = 0;
      wokenAt_ = now_;
      sentCard_.clear();
      if (page_ == Page::Reset) page_ = Page::Device;
      if (voice_ != "confirm") silence();
    }
    card_ = c;
  } else if (t == "nocard") {
    card_ = Card();
    pressed_ = kNone;
    scroll_ = 0;
  } else if (t == "voice") {
    voice_ = str(m["phase"], 8);
    starting_ = false;
    voiceKey_ = str(m["k"], 16);
    voiceText_ = str(m["text"], 3000);
    voiceName_ = str(m["n"]);
    thinkUntil_ = now_ + 60000;
    if (voice_ == "idle") voice_.clear();
    if (voice_ != "listen") silence();
    if (voice_ == "sent") sentUntil_ = now_ + 3000;
    scroll_ = 0;
    pressed_ = kNone;
  } else if (t == "set") {
    if (settings_.apply(m.as<JsonObjectConst>())) changed();
    else report();
  } else if (t == "beep") {
    if (!settings_.mute && settings_.volume) play(Sound::Test);
  } else if (t == "event") {
    const std::string e = str(m["e"], 8);
    // Also one that waits behind the card already shown
    if (e == "question") wokenAt_ = now_, play(Sound::Question);
    if (e == "done") play(Sound::Done);
    if (e == "fail") play(Sound::Error);
  } else if (t == "net") {
    address_.read(m.as<JsonObjectConst>());
    if (platform_.saveAddress) platform_.saveAddress(address_.text());
  } else if (t == "wifi_scan") {
    if (platform_.wifiScan && settings_.wifi) platform_.wifiScan();
  } else if (t == "wifi_add") {
    const std::string name = str(m["n"], 32), password = str(m["p"], 64);
    if (platform_.wifiJoin && settings_.wifi && readableName(name) && (password.empty() || (password.size() >= 8 && password.size() < 64))) platform_.wifiJoin(name, password);
  } else if (t == "wifi_forget") {
    const std::string name = str(m["n"], 32);
    if (platform_.wifiForget && !name.empty()) platform_.wifiForget(name);
  } else if (t == "host") {
    mac_ = str(m["n"], 60);
  } else if (t == "result") {
    toast(str(m["text"], 80), m["ok"] | false);
    sentCard_.clear();
  }
}

void App::simple(const char* type, const char* field, const std::string& value) {
  JsonDocument m;
  m["t"] = type;
  if (field) m[field] = value;
  session().send(m);
}

// ---------- Projects ----------

void App::projects(JsonDocument& m) {
  std::vector<Project> list;
  for (JsonObjectConst r : m["list"].as<JsonArrayConst>()) {
    if (list.size() == kSlots) break;
    const std::string name = str(r["n"]);
    list.push_back({str(r["k"], 16), name, initials(name), str(r["i"], 16), color(r["c"], kTileBg), color(r["f"], kTileInk)});
  }
  // Tiles moved: a finger on one of them meant another project
  if (pressed_ >= kProject && pressed_ < kOption) pressed_ = kNone;
  const std::string before = project_;
  const bool seen = chosenInView();
  projects_ = list;
  missing_.clear();
  asked_.clear();
  for (const auto& p : projects_)
    if (!p.icon.empty() && !pixelsOf(p.icon) && std::find(missing_.begin(), missing_.end(), p.icon) == missing_.end()) missing_.push_back(p.icon);
  if (std::none_of(projects_.begin(), projects_.end(), [&](const Project& p) { return p.key == project_; })) project_ = projects_.empty() ? "" : projects_[0].key;
  // The order changes with every message in some project: whoever looks around in the strip keeps the place
  stripMax_ = std::max(0.0f, float(projects_.size()) * kPitch - (kPitch - kTile) + 28 - W);
  strip_ = std::clamp(strip_, 0.0f, stripMax_);
  // The chosen one must not wander out of view by itself, for example to the front after speaking
  if (project_ != before || (seen && !chosenInView())) center();
}

bool App::chosenInView() const {
  const auto at = std::find_if(projects_.begin(), projects_.end(), [&](const Project& p) { return p.key == project_; });
  const float x = 14 + float(at - projects_.begin()) * kPitch - strip_;
  return at != projects_.end() && x >= 0 && x + kTile <= W;
}

const uint16_t* App::pixelsOf(const std::string& icon) {
  for (size_t i = 0; i < slots_.size(); i++)
    if (!icon.empty() && slots_[i].icon == icon) {
      slots_[i].used = ++uses_;
      return pixels_.data() + i * kIconPixels;
    }
  return nullptr;
}

/** One at a time, and only while nothing more important goes on: a question, a recording, a finger on the display. */
void App::askForIcon() {
  if (session().link() != Link::Connected || cardOpen() || talking() || !voice_.empty() || pressed_ != kNone || sliding_) return;
  if (!asked_.empty()) {
    // No answer: initials do as well
    if (now_ - askedAt_ > 4000) asked_.clear();
    return;
  }
  if (missing_.empty()) return;
  asked_ = missing_.front();
  missing_.erase(missing_.begin());
  askedAt_ = now_;
  simple("icon", "i", asked_);
}

void App::icon(JsonDocument& m) {
  const std::string name = str(m["i"], 16);
  if (name.empty() || name != asked_) return;
  asked_.clear();
  const char* data = m["d"] | "";
  if (!*data) return;
  if (pixels_.empty()) {
    pixels_.resize(kIconPixels * kSlots);
    slots_.resize(kSlots);
  }
  const auto slot = std::min_element(slots_.begin(), slots_.end(), [](const Slot& a, const Slot& b) { return a.used < b.used; });
  slot->icon.clear();
  uint16_t* to = pixels_.data() + (slot - slots_.begin()) * kIconPixels;
  if (!unbase64(data, reinterpret_cast<uint8_t*>(to), kIconPixels * 2)) return;
  slot->icon = name;
  slot->used = ++uses_;
  if (tab_ == Tab::Talk) dirty_ = true;
}

void App::center() {
  const auto at = std::find_if(projects_.begin(), projects_.end(), [&](const Project& p) { return p.key == project_; });
  strip_ = std::clamp(float(at - projects_.begin()) * kPitch + 14 + kTile / 2 - W / 2, 0.0f, stripMax_);
}

// ---------- Speaking ----------

void App::silence() {
  starting_ = latched_ = false;
  if (!recording_) return;
  recording_ = false;
  if (platform_.record) platform_.record(false);
}

void App::startTalking() {
  if (project_.empty()) return;
  voice_.clear();
  starting_ = true;
  latched_ = false;
  startingAt_ = now_;
  simple("talk", "p", project_);
  if (platform_.mic && platform_.record) {
    recording_ = true;
    platform_.record(true);
  }
}

void App::stopTalking() {
  const bool was = talking();
  silence();
  if (!was) return;
  voice_ = "think";
  thinkUntil_ = now_ + 60000;
  simple("talk_end");
}

void App::audio(const int16_t* samples, size_t n) {
  if (recording_) session().audio(samples, n);
}

// ---------- Touch ----------

int App::hitAt(int x, int y) const {
  for (auto h = hits_.rbegin(); h != hits_.rend(); ++h)
    if (x >= h->x && x < h->x + h->w && y >= h->y && y < h->y + h->h) return h->id;
  return kNone;
}

void App::touch(Touch kind, int x, int y, uint32_t now) {
  now_ = now;
  const bool dark = dimmed(now);
  touchedAt_ = now;
  dirty_ = true;
  if (kind == Touch::Down) {
    downX_ = x;
    downY_ = y;
    downAt_ = now;
    scrollFrom_ = scroll_;
    moved_ = sliding_ = false;
    stripFrom_ = strip_;
    // The first tap only lights up the display
    pressed_ = dark ? kNone : hitAt(x, y);
    if (pressed_ == kMic) {
      if (talking()) stopTalking(), pressed_ = kNone;
      else startTalking();
    }
    return;
  }
  if (kind == Touch::Move) {
    // On the keyboard the finger may slide to the key it meant
    if (page_ == Page::Keys && pressed_ >= kSetting + kKey * kParts) {
      const int over = hitAt(x, y);
      if (over >= kSetting + kKey * kParts) pressed_ = over;
      return;
    }
    if (pressed_ >= kProject && pressed_ < kOption && stripMax_ > 0 && std::abs(x - downX_) > 8) {
      sliding_ = true;
      pressed_ = kNone;
    }
    if (sliding_) {
      strip_ = std::clamp(stripFrom_ + downX_ - x, 0.0f, stripMax_);
      return;
    }
    if (std::abs(y - downY_) > 8 && scrollMax_ > 0 && pressed_ != kMic) {
      moved_ = true;
      pressed_ = kNone;
    }
    if (moved_) scroll_ = std::clamp(scrollFrom_ + downY_ - y, 0, scrollMax_);
    return;
  }
  const int id = pressed_;
  pressed_ = kNone;
  sliding_ = false;
  if (id == kMic) {
    // Held: letting go ends it. Tapped: it runs on until the next tap
    if (now - downAt_ >= kHoldMs) stopTalking();
    else latched_ = true;
    return;
  }
  if (id != kNone && !moved_ && hitAt(x, y) == id) release(id);
}

void App::release(int id) {
  if (id >= kSetting) return tapSetting(id - kSetting);
  if (id >= kOption) {
    const size_t i = id - kOption;
    if (i >= card_.options.size() || !sentCard_.empty()) return;
    sentCard_ = card_.key;
    sentAt_ = now_;
    JsonDocument m;
    m["t"] = "answer";
    m["k"] = card_.key;
    m["o"] = card_.options[i].key;
    return session().send(m);
  }
  if (id >= kTab && id < kTab + 4) {
    tab_ = Tab(id - kTab);
    scroll_ = 0;
    return;
  }
  if (id >= kProject && size_t(id - kProject) < projects_.size()) {
    project_ = projects_[id - kProject].key;
    return center();
  }
  switch (id) {
    case kLater:
      return simple("later", "k", card_.key);
    case kOpenCards:
      return simple("cards");
    case kGear:
      return open(Page::Menu);
    case kVoiceSend:
      simple("talk_send", "k", voiceKey_);
      voice_ = "think";
      thinkUntil_ = now_ + 15000;
      return;
    case kVoiceCancel:
      silence();
      voice_.clear();
      return simple("talk_cancel");
    case kVoiceOk:
      voice_.clear();
      return;
  }
}

// ---------- Time ----------

void App::tick(uint32_t now) {
  now_ = now;
  cable_.tick(now);
  air_.tick(now);
  askForIcon();
  // The Mac says what became of an answer; nothing heard means nothing certain
  if (!sentCard_.empty() && now - sentAt_ > 5000) {
    sentCard_.clear();
    toast(tr("Keine Rückmeldung vom Mac", "No reply from the Mac"), false);
  }
  if (page_ != Page::None && dimmed(now)) open(Page::None);
  // Not with every tap on plus: the memory only bears so many writes
  const bool restart = restartAt_ && now >= restartAt_;
  if (unsaved_ && (restart || now - savedAt_ > 2000)) {
    unsaved_ = false;
    if (platform_.saveSettings) platform_.saveSettings(settings_.text());
  }
  if (restart) {
    restartAt_ = 0;
    if (platform_.restart) platform_.restart();
  }
  if ((voice_ == "sent" && now > sentUntil_) || (voice_ == "think" && now > thinkUntil_)) {
    voice_.clear();
    dirty_ = true;
  }
  // No answer to the start of a recording: do not listen on for nobody
  if (starting_ && now - startingAt_ > 5000) {
    silence();
    dirty_ = true;
  }
  if (!toast_.empty() && now > toastUntil_) {
    toast_.clear();
    dirty_ = true;
  }
}

Mood App::mood() const {
  if (session().link() != Link::Connected) return session().link() == Link::Waiting ? Mood::Sleep : Mood::Wave;
  if (voice_ == "sent") return Mood::Cheer;
  if (mood_ == "wave") return Mood::Wave;
  if (mood_ == "cheer") return Mood::Cheer;
  if (mood_ == "work") return Mood::Work;
  return mood_ == "idle" ? Mood::Idle : Mood::Sleep;
}

bool App::asleep(uint32_t now) const {
  if (!settings_.off || (settings_.cable && battery_.usb()) || session().link() == Link::Code || !voice_.empty() || starting_) return false;
  return std::min(now - touchedAt_, now - wokenAt_) >= uint32_t(settings_.off) * 60000;
}

bool App::dimmed(uint32_t now) const {
  if (asleep(now)) return true;
  if (cardOpen() || session().link() == Link::Code || !voice_.empty() || starting_) return false;
  return std::min(now - touchedAt_, now - wokenAt_) >= kDimMs;
}

int App::brightness(uint32_t now) const {
  const int full = settings_.bright;
  if (asleep(now)) return 0;
  if (dimmed(now)) return std::max(4, full * (mood() == Mood::Sleep ? 12 : 35) / 85);
  // A question may stand out a little, but not blind anyone who set the display dark
  return cardOpen() || session().link() == Link::Code || !voice_.empty() || starting_ ? std::min(100, full + 15) : full;
}

Light App::light(uint32_t now) const {
  if (!cardOpen()) return {};
  const float a = 0.5f + 0.5f * std::sin((now - start_) / 1000.0f * 3.2f);
  return {uint8_t(6 + 74 * a), uint8_t(3 + 36 * a), uint8_t(4 * a)};
}

// ---------- Picture ----------

bool App::draw(uint32_t now) {
  now_ = now;
  // Mascot and recording move, everything else only changes with a message or a tap
  const bool moves = cardOpen() || talking() || voice_ == "think" || voice_ == "sent" || (page_ == Page::None && (session().link() != Link::Connected || tab_ == Tab::Home));
  // Nothing to see: whatever changed is painted when the display lights up again
  if (asleep(now)) return false;
  if (!dirty_ && !(moves && now - drawnAt_ >= 66)) return false;
  dirty_ = false;
  drawnAt_ = now;
  hits_.clear();
  scrollMax_ = 0;
  const float t = (now - start_) / 1000.0f;
  c_.clip();
  c_.clear(kBg);
  if (session().link() != Link::Connected) {
    if (page_ != Page::None) drawSettings();
    else drawLink(t);
    drawToast(now);
    return true;
  }
  const bool speaking = talking() || voice_ == "think" || voice_ == "confirm";
  if (cardOpen() && !speaking) {
    drawCard(t);
  } else if (page_ != Page::None && !speaking && voice_.empty()) {
    drawSettings();
  } else {
    if (speaking || !voice_.empty() || tab_ == Tab::Talk) drawTalk(t);
    else if (tab_ == Tab::Threads) drawThreads();
    else if (tab_ == Tab::Limits) drawLimits();
    else drawHome(t);
    drawTabs();
  }
  drawToast(now);
  return true;
}

int App::scrolled(int content, int y0, int y1) {
  scrollMax_ = std::max(0, content - (y1 - y0));
  scroll_ = std::clamp(scroll_, 0, scrollMax_);
  if (scrollMax_) {
    const float h = float(y1 - y0) * (y1 - y0) / content, y = y0 + (y1 - y0 - h) * scroll_ / scrollMax_;
    c_.roundRect(W - 5, y, 3, h, 1.5f, kLine);
  }
  return scroll_;
}

void App::button(float x, float y, float w, float h, const std::string& label, Color fill, Color ink, int id) {
  const bool down = pressed_ == id;
  c_.roundRect(x, y, w, h, 10, down ? kLine : fill);
  if (fill == kBg && !down) c_.frame(x, y, w, h, 10, 1.2f, kLine);
  // Long options take a second line instead of losing their end
  const auto lines = Canvas::wrap(font_strong, label, int(w) - 16, 2);
  const int step = 17, top = int(y + (h - Canvas::lineHeight(font_strong) - (int(lines.size()) - 1) * step) / 2);
  for (size_t i = 0; i < lines.size(); i++) c_.centered(font_strong, int(x + w / 2), top + int(i) * step, lines[i], down ? kText : ink);
  hit(x, y, w, h, id);
}

void App::chevron(float x, float y, Color c) {
  c_.taper(x - 2, y - 5, 1.4f, x + 3, y, 1.4f, c);
  c_.taper(x + 3, y, 1.4f, x - 2, y + 5, 1.4f, c);
}

void App::drawHeader(const std::string& title) {
  c_.text(font_title, kPad, 9, title, kText);
  c_.text(font_small, W - kPad - Canvas::width(font_small, clock_), 14, clock_, kMuted);
}

void App::drawTabs() {
  c_.rect(0, kTabs, W, H - kTabs, kInk);
  c_.rect(0, kTabs, W, 1, kLine);
  const char* names[4] = {tr("Start", "Home"), "Threads", "Limits", tr("Reden", "Speak")};
  for (int i = 0; i < 4; i++) {
    const float x = 30 + i * 60, y = kTabs + 17;
    const bool on = int(tab_) == i;
    const Color c = on ? kText : kLaptopEdge;
    if (i == 0) {
      c_.leaf(x, y + 9, 0, 19, 9, c);
      c_.leaf(x, y + 9, -48, 15, 8, c);
      c_.leaf(x, y + 9, 48, 15, 8, c);
    } else if (i == 1) {
      for (int k = -1; k < 2; k++) {
        c_.circle(x - 8, y + k * 6, 1.8f, k < 0 && wait_ ? kAmber : c);
        c_.taper(x - 3, y + k * 6, 1.2f, x + 9, y + k * 6, 1.2f, c);
      }
    } else if (i == 2) {
      c_.arc(x, y + 4, 9, 2.6f, 180, 360, c);
      c_.taper(x, y + 4, 1.8f, x + 4, y - 1, 1.0f, c);
    } else {
      c_.taper(x, y - 5, 4, x, y + 1, 4, c);
      c_.arc(x, y + 1, 7, 1.8f, 0, 180, c);
      c_.taper(x, y + 8, 0.9f, x, y + 10, 0.9f, c);
    }
    c_.centered(font_small, int(x), kTabs + 30, names[i], on ? kText : kMuted);
    hit(i * 60, kTabs, 60, H - kTabs, kTab + i);
  }
}

void App::drawToast(uint32_t now) {
  if (toast_.empty() || now > toastUntil_) return;
  const auto lines = Canvas::wrap(font_strong, toast_, W - 64, 2);
  const int h = int(lines.size()) * 18 + 16, y = kTabs - h - 8;
  c_.roundRect(12, y, W - 24, h, 10, kRaised);
  c_.circle(27, y + h / 2.0f, 4, toastOk_ ? kGreen : kAmber);
  for (size_t i = 0; i < lines.size(); i++) c_.text(font_strong, 40, y + 8 + int(i) * 18, lines[i], kText);
}

void App::drawLink(float t) {
  const Link l = session().link();
  std::string title, text;
  if (l == Link::Code) {
    c_.centered(font_title, W / 2, 34, tr("Koppeln", "Pair"), kText);
    const std::string code = session().code();
    c_.roundRect(14, 82, W - 28, 78, 14, kSurface);
    const int w = Canvas::width(font_code, code.substr(0, 3)), gap = 14, x = (W - 2 * w - gap) / 2;
    c_.text(font_code, x, 121 - Canvas::lineHeight(font_code) / 2, code.substr(0, 3), kText);
    c_.text(font_code, x + w + gap, 121 - Canvas::lineHeight(font_code) / 2, code.substr(3), kText);
    text = std::string(tr("Gib diesen Code am Mac ein: ", "Enter this code on the Mac: ")) + kProduct + tr(", Einstellungen, Geräte.", ", Settings, Devices.");
    int y = 182;
    for (const auto& line : Canvas::wrap(font_body, text, W - 36)) c_.centered(font_body, W / 2, y, line, kMuted), y += 20;
    return;
  }
  if (l == Link::Unpaired) {
    title = tr("Hallo!", "Hello!");
    text = std::string(tr("Koppel mich am Mac: ", "Pair me on the Mac: ")) + kProduct + tr(", Einstellungen, Geräte.", ", Settings, Devices.");
  } else {
    title = tr("Nicht verbunden", "Not connected");
    text = std::string(tr("USB-Kabel an den Mac stecken und ", "Plug the USB cable into the Mac and open ")) + kProduct + tr(" öffnen.", ".");
    if (settings_.wifi && address_.known()) {
      if (!wifi_.problem.empty()) text = problemText();
      else if (wifi_.radio == Wifi::Online) text = tr("Ich suche deinen Mac im WLAN …", "Looking for your Mac in the Wi-Fi …");
      else if (wifi_.radio == Wifi::Joining || wifi_.scanning) text = tr("Ich verbinde mich mit dem WLAN …", "Connecting to the Wi-Fi …");
      else text = tr("Kein bekanntes WLAN in der Nähe. Nimm das Kabel oder wähle ein Netz am Zahnrad.", "No known Wi-Fi around. Use the cable or choose a network behind the gear.");
    }
  }
  drawBattery(W - 42, 11);
  drawGear();
  drawMascot(c_, W / 2, 122 + kMore * 0.5f, 1.1f + kMore * 0.004f, mood(), t, kBg);
  c_.centered(font_title, W / 2, 214 + kMore * 9 / 10, title, kText);
  const auto lines = Canvas::wrap(font_body, text, W - 32, 4);
  int y = (lines.size() > 3 ? 240 : 246) + kMore * 9 / 10;
  for (const auto& line : lines) c_.centered(font_body, W / 2, y, line, kMuted), y += 19;
}

void App::drawHome(float t) {
  c_.text(font_small, kPad, 11, kProduct, kMuted);
  const int clockX = W - 40 - Canvas::width(font_small, clock_);
  c_.text(font_small, clockX, 11, clock_, kMuted);
  drawBattery(clockX - 8, 11);
  drawGear();
  const Mood m = mood();
  drawMascot(c_, W / 2, 112 + kMore * 0.55f, 1 + kMore * 0.006f, m, t, kBg);
  std::string title, text;
  if (wait_) title = std::to_string(wait_) + (wait_ == 1 ? tr(" wartet auf dich", " needs you") : tr(" warten auf dich", " need you"));
  else if (m == Mood::Cheer) title = tr("Geschafft!", "Done!");
  else if (run_) title = std::to_string(run_) + (run_ == 1 ? tr(" Thread läuft", " thread running") : tr(" Threads laufen", " threads running"));
  else title = m == Mood::Idle ? tr("Alles erledigt", "All done") : tr("Gerade ist Ruhe", "All quiet");
  if (!threads_.empty()) text = threads_[0].text;
  if (wait_) {
    // The way back to a question put off with "later"
    hit(0, 42, W, 138 + kMore, kOpenCards);
    button(24, 180 + kMore, W - 48, 28, title, kAmber, kInk, kOpenCards);
    chevron(W - 40, 194 + kMore, pressed_ == kOpenCards ? kText : kInk);
  } else {
    c_.centered(font_title, W / 2, 187 + kMore, title, kText);
  }
  c_.centered(font_body, W / 2, 211 + kMore, Canvas::fit(font_body, text, W - 30), kMuted);
  const struct {
    int n;
    Color c;
    const char* label;
  } chips[3] = {{wait_, kAmber, tr("wartet", "waiting")}, {run_, kGreen, tr("läuft", "running")}, {done_, kAccentText, tr("fertig", "done")}};
  for (int i = 0; i < 3; i++) {
    const float x = kPad + i * 72;
    c_.roundRect(x, 236 + kMore, 68, 26, 8, kSurface);
    const std::string n = std::to_string(std::min(chips[i].n, 99));
    const int w = 11 + Canvas::width(font_strong, n) + 4 + Canvas::width(font_small, chips[i].label);
    const int l = int(x + 34 - w / 2);
    c_.circle(l + 3, 249 + kMore, 3, chips[i].n ? chips[i].c : kLine);
    const int after = c_.text(font_strong, l + 10, 240 + kMore, n, chips[i].n ? kText : kMuted);
    c_.text(font_small, after + 4, 242 + kMore, chips[i].label, kMuted);
  }
}

void App::drawThreads() {
  drawHeader("Threads");
  if (threads_.empty()) {
    c_.centered(font_body, W / 2, 140, tr("Gerade ist nichts los.", "Nothing going on right now."), kMuted);
    return;
  }
  const int y0 = kHead + 8, y1 = kTabs;
  std::vector<std::vector<std::string>> lines;
  int content = 0;
  for (const auto& r : threads_) {
    lines.push_back(Canvas::wrap(font_body, r.text, W - 58, 2));
    content += int(lines.back().size()) * 18 + 33;
  }
  int y = y0 - scrolled(content, y0, y1);
  c_.clip(y0, y1);
  for (size_t i = 0; i < threads_.size(); i++) {
    const char m = threads_[i].mark;
    const int h = int(lines[i].size()) * 18 + 27;
    c_.roundRect(10, y, W - 20, h, 10, m == 'w' && pressed_ == kOpenCards ? kLine : kSurface);
    c_.circle(23, y + 15, 4, markColor(m));
    if (m == 'w') {
      chevron(W - 24, y + 15, kAmber);
      hit(10, y, W - 20, h, kOpenCards);
    }
    const char* label = m == 'w' ? tr("Wartet auf dich", "Needs you") : m == 'r' ? tr("Läuft", "Running") : m == 'f' ? tr("Fehlgeschlagen", "Failed") : tr("Fertig", "Done");
    c_.text(font_small, 35, y + 7, label, m == 'w' ? kAmber : m == 'f' ? kRed : kMuted);
    for (size_t k = 0; k < lines[i].size(); k++) c_.text(font_body, 35, y + 23 + int(k) * 18, lines[i][k], kText);
    y += h + 6;
  }
  c_.clip();
}

void App::drawLimits() {
  drawHeader("Limits");
  if (limits_.empty()) {
    c_.centered(font_body, W / 2, 140, tr("Noch keine Werte.", "No values yet."), kMuted);
    return;
  }
  const int y0 = kHead + 8, y1 = kTabs;
  int content = 0;
  for (const auto& a : limits_) content += 38 + std::max(1, int(a.windows.size())) * 21;
  int y = y0 - scrolled(content, y0, y1);
  c_.clip(y0, y1);
  for (const auto& a : limits_) {
    const int rows = std::max(1, int(a.windows.size())), h = 32 + rows * 21;
    const std::string read = a.read.empty() ? "" : tr("Stand ", "as of ") + a.read;
    c_.roundRect(10, y, W - 20, h, 10, kSurface);
    c_.roundRect(18, y + 7, 22, 18, 5, kLine);
    c_.centered(font_small, 29, y + 8, a.initials, kText);
    c_.text(font_strong, 47, y + 7, Canvas::fit(font_strong, a.name, W - 74 - (read.empty() ? 0 : Canvas::width(font_small, read) + 8)), kText);
    c_.text(font_small, W - 18 - Canvas::width(font_small, read), y + 8, read, kMuted);
    if (a.windows.empty()) c_.text(font_small, 18, y + 32, tr("Noch keine Werte", "No values yet"), kMuted);
    for (size_t i = 0; i < a.windows.size(); i++) {
      const auto& w = a.windows[i];
      const int ry = y + 31 + int(i) * 21;
      const Color col = w.left < 0 ? kLine : w.left <= 10 ? kRed : w.left <= 30 ? kAmber : kGreen;
      c_.text(font_small, 18, ry, Canvas::fit(font_small, w.label, 34), kMuted);
      c_.roundRect(54, ry + 5, 50, 6, 3, kLine);
      if (w.left > 0) c_.roundRect(54, ry + 5, std::max(6.0f, 50 * w.left / 100.0f), 6, 3, col);
      // The desktop shows what is used up, the display what is left: a bare number would be read the wrong way round
      c_.text(font_small, 110, ry, w.left < 0 ? "–" : std::to_string(w.left) + tr(" % frei", " % left"), kText);
      c_.text(font_small, W - 18 - Canvas::width(font_small, w.at), ry, w.at, kMuted);
    }
    y += h + 6;
  }
  c_.clip();
}

/** Which project hears it: all of them as a strip to slide, the chosen one with a ring and its name below. */
void App::drawProjects(bool free) {
  // Few projects sit in the middle
  const float left = stripMax_ > 0 ? 14 - strip_ : (W - (projects_.size() * kPitch - (kPitch - kTile))) / 2.0f;
  for (size_t i = 0; i < projects_.size(); i++) {
    const auto& p = projects_[i];
    const float x = left + i * kPitch;
    if (x > W || x + kTile < 0) continue;
    const bool on = p.key == project_;
    // While it listens the others step back, so that there is no doubt who is meant
    const float alpha = on ? 1 : free ? 0.75f : 0.2f;
    if (const uint16_t* px = pixelsOf(p.icon)) {
      c_.image(int(std::lround(x * kScale)), int(std::lround(kStripY * kScale)), kIconEdge, kIconEdge, px, alpha);
    } else {
      const auto fade = [&](Color c) {
        Color out = 0;
        for (int s : {16, 8, 0}) out |= Color((c >> s & 255) * alpha + (kBg >> s & 255) * (1 - alpha)) << s;
        return out;
      };
      c_.roundRect(x, kStripY, kTile, kTile, kTile / 4, fade(p.bg));
      c_.centered(font_strong, int(x + kTile / 2), kStripY + (kTile - Canvas::lineHeight(font_strong)) / 2, p.letters, fade(p.fg));
    }
    if (on) {
      c_.frame(x - 4, kStripY - 4, kTile + 8, kTile + 8, 12, 2.4f, kAccentText);
      c_.centered(font_strong, W / 2, kStripY + kTile + 6, Canvas::fit(font_strong, p.name, W - 28), kText);
    }
    if (free) hit(x - (kPitch - kTile) / 2.0f, kStripY - 8, kPitch, kTile + 16, kProject + int(i));
  }
}

void App::drawTalk(float t) {
  if (voice_ == "confirm") {
    drawHeader(tr("Abschicken?", "Send this?"));
    c_.text(font_small, kPad, 38, Canvas::fit(font_small, std::string(tr("An ", "To ")) + voiceName_, W - 28), kMuted);
    const auto lines = Canvas::wrap(font_body, voiceText_, W - 48);
    const int y0 = 58, y1 = 214 + kMore;
    c_.roundRect(10, y0, W - 20, y1 - y0, 10, kSurface);
    int y = y0 + 9 - scrolled(int(lines.size()) * 19 + 18, y0, y1);
    c_.clip(y0 + 3, y1 - 3);
    for (const auto& l : lines) c_.text(font_body, 22, y, l, kText), y += 19;
    c_.clip();
    button(10, 222 + kMore, 100, 40, tr("Verwerfen", "Discard"), kBg, kText, kVoiceCancel);
    button(118, 222 + kMore, 112, 40, tr("Senden", "Send"), kAccent, kWhite, kVoiceSend);
    return;
  }
  if (voice_ == "sent") {
    drawMascot(c_, W / 2, 118 + kMore / 2, 1, Mood::Cheer, t, kBg);
    c_.centered(font_title, W / 2, 196 + kMore / 2, tr("Abgeschickt", "Sent"), kText);
    c_.centered(font_body, W / 2, 222 + kMore / 2, Canvas::fit(font_body, std::string(tr("An ", "To ")) + voiceName_, W - 30), kMuted);
    return;
  }
  if (voice_ == "error") {
    drawHeader(tr("Sprechen", "Speak"));
    int y = 100;
    for (const auto& l : Canvas::wrap(font_body, voiceText_, W - 40, 5)) c_.centered(font_body, W / 2, y, l, kText), y += 20;
    button(60, 216 + kMore, 120, 40, "OK", kRaised, kText, kVoiceOk);
    return;
  }
  drawHeader(tr("Sprechen", "Speak"));
  const bool listen = talking(), think = voice_ == "think";
  if (projects_.empty()) {
    c_.centered(font_body, W / 2, 140, tr("Kein Projekt da.", "No project there."), kMuted);
    return;
  }
  drawProjects(!listen && !think);
  const float cx = W / 2, cy = 158 + kMore / 2;
  if (listen)
    for (int i = 0; i < 2; i++) {
      const float p = std::fmod(t * 0.7f + i * 0.5f, 1.0f);
      c_.ring(cx, cy, 42 + p * 20, 2.4f, kRed, (1 - p) * 0.8f);
    }
  if (think) {
    c_.ring(cx, cy, 40, 4, kLine);
    const float a = std::fmod(t * 300, 360.0f);
    c_.arc(cx, cy, 40, 4, a, a + 80, kAccentText);
  } else {
    c_.circle(cx, cy, 42, listen ? kRed : kAccent);
    if (listen && latched_) {
      c_.roundRect(cx - 12, cy - 12, 24, 24, 5, kWhite);
    } else {
      c_.taper(cx, cy - 13, 8, cx, cy - 1, 8, kWhite);
      c_.arc(cx, cy - 1, 14, 3, 0, 180, kWhite);
      c_.taper(cx, cy + 14, 1.5f, cx, cy + 20, 1.5f, kWhite);
    }
    hit(cx - 54, cy - 54, 108, 108, kMic);
  }
  const std::string main = think    ? tr("Einen Moment …", "One moment …")
                           : listen ? (latched_ ? tr("Tippen, wenn du fertig bist", "Tap when you are done") : tr("Ich höre zu …", "Listening …"))
                                    : tr("Tippen oder halten", "Tap or hold");
  c_.centered(font_body, W / 2, 224 + kMore * 3 / 4, main, kText);
  if (!platform_.mic) c_.centered(font_small, W / 2, 246 + kMore * 3 / 4, tr("Es hört das Mikrofon am Mac", "The Mac's microphone listens"), kMuted);
  else if (!listen && !think) c_.centered(font_small, W / 2, 246 + kMore * 3 / 4, tr("Vor dem Senden siehst du den Text", "You see the text before it is sent"), kMuted);
}

void App::drawCard(float t) {
  // Amber head: seen from across the room
  constexpr int head = 62;
  const float pulse = 0.5f + 0.5f * std::sin(t * 3.2f);
  c_.rect(0, 0, W, head, kAmber);
  c_.rect(0, head, W, 3, Color(0xC27A0E) + (Color(pulse * 40) << 16));
  c_.clip(0, head);
  drawMascot(c_, 34, 45, 0.52f, Mood::Work == mood() ? Mood::Work : Mood::Idle, t, kAmber);
  c_.clip();
  c_.text(font_title, 68, 12, card_.permission ? tr("Darf ich?", "May I?") : tr("Kurze Frage", "Quick question"), kInk);
  if (card_.more) c_.text(font_small, 68, 36, (german() ? "und " : "and ") + std::to_string(card_.more) + tr(" weitere", " more"), kInk);
  const bool sent = !sentCard_.empty();
  // Permission: what for; question: the whole text. Buttons come below it, so that nothing is approved unread
  const auto title = Canvas::wrap(card_.permission ? font_strong : font_body, card_.title, W - 34);
  const auto text = Canvas::wrap(font_body, card_.text, W - 52);
  const int titleH = int(title.size()) * 19, textH = text.empty() ? 0 : int(text.size()) * 19 + 26;
  const int buttonsH = card_.readOnly ? 104 : int(card_.options.size()) * 46 + 36;
  const int y0 = head + 3, content = 12 + titleH + textH + 10 + buttonsH;
  const int offset = scrolled(content, y0, H);
  int y = y0 + 12 - offset;
  c_.clip(y0, H);
  for (const auto& l : title) c_.text(card_.permission ? font_strong : font_body, 14, y, l, kText), y += 19;
  if (!text.empty()) {
    c_.roundRect(10, y + 6, W - 20, int(text.size()) * 19 + 14, 8, kSurface);
    int ty = y + 13;
    for (const auto& l : text) c_.text(font_body, 20, ty, l, kMuted), ty += 19;
    y += textH;
  }
  // Short cards keep their buttons at the bottom, where the thumb is
  y = std::max(y + 10, H - buttonsH - offset);
  if (card_.readOnly) {
    c_.roundRect(10, y, W - 20, 44, 10, kSurface);
    c_.roundRect(24, y + 19, 15, 12, 3, kAmber);
    c_.arc(31.5f, y + 19, 5, 2, 180, 360, kAmber);
    c_.text(font_strong, 50, y + 13, tr("Am Mac bestätigen", "Confirm on the Mac"), kText);
    button(10, y + 52, W - 20, 40, tr("Später", "Later"), kBg, kText, kLater);
  } else {
    for (size_t i = 0; i < card_.options.size(); i++) {
      const bool primary = card_.permission && i == 0;
      button(10, y, W - 20, 40, sent ? tr("Wird gesendet …", "Sending …") : card_.options[i].name, primary ? kText : kRaised, primary ? kInk : kText, kOption + int(i));
      y += 46;
    }
    c_.centered(font_small, W / 2, y + 6, tr("Später", "Later"), kMuted);
    hit(60, y - 2, 120, 34, kLater);
  }
  // Nothing under the amber head can be tapped
  hit(0, 0, W, y0, kNone);
  c_.clip();
  if (scrollMax_ - offset > 4) {
    c_.circle(W / 2, H - 16, 12, kLine);
    c_.taper(W / 2 - 4, H - 18, 1.3f, W / 2, H - 14, 1.3f, kText);
    c_.taper(W / 2, H - 14, 1.3f, W / 2 + 4, H - 18, 1.3f, kText);
  }
}
}  // namespace buddy
