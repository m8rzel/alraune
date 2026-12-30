// The settings on the display: a menu with pages, everything as rows wide enough for a finger.
#include <cstdio>

#include "app.h"
#include "palette.h"

namespace buddy {
namespace {
constexpr int kRow = 44, kGap = 6, kTop = 44;
/** Minus, value and plus of a row with steps. */
constexpr int kMinus = 117, kPlus = 194, kStep = 34;
/** Ways to tap a row. */
constexpr int kDown = 1, kUp = 2, kParts = 4;
std::string halfHour(int n) {
  char s[8];
  std::snprintf(s, sizeof s, "%02d:%s", n / 2, n % 2 ? "30" : "00");
  return s;
}
}  // namespace

std::string App::batteryText() const {
  if (!battery_.known()) return tr("unbekannt", "unknown");
  if (!battery_.present()) return tr("keiner erkannt", "none found");
  char volts[12];
  std::snprintf(volts, sizeof volts, german() ? "%d,%02d V" : "%d.%02d V", battery_.millivolts() / 1000, battery_.millivolts() % 1000 / 10);
  if (battery_.usb()) return volts;
  return std::to_string(battery_.percent()) + " % (" + volts + ")";
}

std::vector<App::Item> App::items() const {
  const Settings& s = settings_;
  const bool on = session_.link() == Link::Connected;
  const auto percent = [](int n) { return std::to_string(n) + " %"; };
  switch (page_) {
    case Page::Menu:
      return {{Item::Go, kPageSound, tr("Ton", "Sound"), s.mute || !s.volume ? tr("stumm", "muted") : percent(s.volume)},
              {Item::Go, kPageDisplay, tr("Anzeige", "Display"), percent(s.bright)},
              {Item::Go, kPageDevice, tr("Gerät", "Device"), battery_.percent() >= 0 ? percent(battery_.percent()) : ""}};
    case Page::Sound: {
      std::vector<Item> list{{Item::Step, kVolume, tr("Lautstärke", "Volume"), percent(s.volume)},
                             {Item::Toggle, kMute, tr("Stumm", "Mute"), "", s.mute},
                             {Item::Act, kTest, tr("Probeton spielen", "Play a test tone"), ""},
                             {Item::Toggle, kToneQuestion, tr("Neue Frage", "New question"), "", s.question},
                             {Item::Toggle, kToneDone, tr("Thread fertig", "Thread done"), "", s.done},
                             {Item::Toggle, kToneError, tr("Fehler", "Failed"), "", s.error},
                             {Item::Toggle, kQuiet, tr("Ruhezeit", "Quiet hours"), "", s.quiet}};
      if (s.quiet) {
        list.push_back({Item::Step, kQuietFrom, tr("Ruhe ab", "Quiet from"), halfHour(s.quietFrom)});
        list.push_back({Item::Step, kQuietTo, tr("Ruhe bis", "Quiet until"), halfHour(s.quietTo)});
      }
      return list;
    }
    case Page::Display:
      return {{Item::Step, kBright, tr("Helligkeit", "Brightness"), percent(s.bright)},
              {Item::Step, kOff, tr("Aus nach", "Off after"), s.off ? std::to_string(s.off) + " min" : tr("nie", "never")},
              {Item::Toggle, kCable, tr("Am Kabel anlassen", "Stay on with cable"), "", s.cable},
              {Item::Pick, kLanguage, tr("Sprache", "Language"), s.language == Language::Mac ? tr("wie am Mac", "as on the Mac") : s.language == Language::German ? "Deutsch" : "English"}};
    case Page::Device:
      return {{Item::Info, 0, tr("Akku", "Battery"), batteryText()},
              {Item::Info, 0, tr("Verbindung", "Connection"), on ? tr("USB-Kabel", "USB cable") : tr("getrennt", "none")},
              {Item::Info, 0, "Mac", !session_.paired() ? tr("nicht gekoppelt", "not paired") : mac_.empty() ? tr("gekoppelt", "paired") : mac_},
              {Item::Info, 0, "Version", platform_.firmware},
              {Item::Act, kRestart, tr("Neu starten", "Restart"), ""},
              {Item::Go, kPageReset, tr("Zurücksetzen", "Reset"), ""}};
    default:
      return {};
  }
}

void App::open(Page p) {
  page_ = p;
  pageAt_ = now_;
  scroll_ = 0;
  dirty_ = true;
}

void App::changed() {
  dirty_ = true;
  savedAt_ = now_;
  unsaved_ = true;
  report();
}

/** The Mac always gets all of them: whoever changed something last, both sides show the same. */
void App::report() {
  JsonDocument m;
  m["t"] = "settings";
  settings_.write(m);
  session_.send(m);
}

void App::reportPower() {
  JsonDocument m;
  m["t"] = "power";
  m["usb"] = battery_.usb();
  if (battery_.known()) m["bat"] = battery_.present();
  if (battery_.present()) m["mv"] = battery_.millivolts() / 10 * 10;
  if (battery_.percent() >= 0) m["pct"] = battery_.percent();
  session_.send(m);
}

void App::power(int millivolts, bool usb, uint32_t now) {
  now_ = now;
  const auto look = [this] { return std::to_string(battery_.percent()) + (battery_.usb() ? "u" : "") + (battery_.present() ? "b" : ""); };
  const std::string before = look();
  const bool plugged = battery_.known() && usb != battery_.usb();
  battery_.add(millivolts, usb);
  if (page_ == Page::Device) dirty_ = true;
  if (look() == before) return;
  dirty_ = true;
  if (plugged) wokenAt_ = now;
  reportPower();
  const int p = battery_.percent();
  if (p < 0 || p > kLow + 10) lowTold_ = false;
  if (p >= 0 && p <= kLow && !lowTold_) {
    lowTold_ = true;
    wokenAt_ = now;
    toast(tr("Akku fast leer, bitte ans Kabel", "Battery low, please plug in"), false);
  }
}

void App::toast(const std::string& text, bool ok) {
  toast_ = text;
  toastOk_ = ok;
  toastUntil_ = now_ + 2600;
  dirty_ = true;
}

void App::play(Sound s) {
  if (!platform_.play || talking() || !voice_.empty()) return;
  if (s != Sound::Test) {
    if (!settings_.sounds(s) || settings_.quietAt(clock_)) return;
    // Several at once are one sound; only a question may follow something less important right away
    const uint32_t gap = s == Sound::Question && lastSound_ != Sound::Question ? 1500 : 10000;
    if (played_ && now_ - playedAt_ < gap) return;
    played_ = true;
    playedAt_ = now_;
    lastSound_ = s;
  }
  platform_.play(s, settings_.volume);
}

/** Forget the Mac and all settings. The Mac hears about it if it is there, so that it can pair again right away. */
void App::reset() {
  JsonDocument m;
  m["t"] = "forget";
  session_.send(m);
  settings_ = Settings();
  unsaved_ = false;
  if (platform_.saveSettings) platform_.saveSettings("");
  session_.forgetKey();
  page_ = Page::None;
  restartAt_ = now_ + 400;
}

void App::tapSetting(int id) {
  const int what = id / kParts, part = id % kParts;
  Settings& s = settings_;
  const int step = part == kUp ? 1 : -1;
  switch (what) {
    case kBack:
      return open(page_ == Page::Menu ? Page::None : page_ == Page::Reset ? Page::Device : Page::Menu);
    case kPageSound: return open(Page::Sound);
    case kPageDisplay: return open(Page::Display);
    case kPageDevice: return open(Page::Device);
    case kPageReset: return open(Page::Reset);
    case kResetNow:
      // A double tap on the row before must not already mean this
      if (now_ - pageAt_ > 700) reset();
      return;
    case kRestart:
      restartAt_ = now_ + 400;
      return toast(tr("Startet neu …", "Restarting …"), true);
    case kTest:
      if (!platform_.play) return toast(tr("Kein Ton auf diesem Gerät", "No sound on this device"), false);
      if (s.mute || !s.volume) return toast(tr("Der Ton ist stumm", "The sound is muted"), false);
      return play(Sound::Test);
    case kVolume: {
      const int before = s.volume;
      s.volume = std::clamp((s.volume + (step > 0 ? 10 : 9)) / 10 * 10 + (step > 0 ? 0 : -10), 0, 100);
      if (s.volume != before) changed();
      return;
    }
    case kMute: s.mute = !s.mute; break;
    case kToneQuestion: s.question = !s.question; break;
    case kToneDone: s.done = !s.done; break;
    case kToneError: s.error = !s.error; break;
    case kQuiet: s.quiet = !s.quiet; break;
    case kQuietFrom: s.quietFrom = (s.quietFrom + step + 48) % 48; break;
    case kQuietTo: s.quietTo = (s.quietTo + step + 48) % 48; break;
    case kBright: s.bright = std::clamp((s.bright + (step > 0 ? 10 : 9)) / 10 * 10 + (step > 0 ? 0 : -10), 10, 100); break;
    case kOff: {
      constexpr int n = std::size(kOffChoices);
      const int at = int(std::find(std::begin(kOffChoices), std::end(kOffChoices), s.off) - std::begin(kOffChoices));
      s.off = kOffChoices[std::clamp(at + step, 0, n - 1)];
      break;
    }
    case kCable: s.cable = !s.cable; break;
    case kLanguage: s.language = Language((int(s.language) + 1) % 3); break;
    default: return;
  }
  changed();
}

void App::drawGear() {
  const float x = W - 20, y = 18;
  const Color c = pressed_ == kGear ? kText : kMuted;
  for (int i = 0; i < 8; i++) {
    const float a = i * 0.7853982f;
    c_.taper(x + std::cos(a) * 6, y + std::sin(a) * 6, 1.7f, x + std::cos(a) * 8.2f, y + std::sin(a) * 8.2f, 1.4f, c);
  }
  c_.ring(x, y, 5, 3, c);
  hit(W - 52, 0, 52, 42, kGear);
}

/** Only without a cable: with it the voltage says little about how full the battery is. */
int App::drawBattery(int right, int y) {
  const int p = battery_.percent();
  if (p < 0) return right;
  const Color c = p <= kLow ? kRed : p <= 30 ? kAmber : kMuted;
  c_.frame(right - 22, y + 3, 19, 10, 3, 1.2f, c);
  c_.rect(right - 3, y + 6, 2, 4, c);
  if (p > 2) c_.roundRect(right - 20, y + 5, std::max(2.0f, 15 * p / 100.0f), 6, 1.5f, c);
  const std::string text = std::to_string(p) + " %";
  const int x = right - 26 - Canvas::width(font_small, text);
  c_.text(font_small, x, y, text, c);
  return x - 8;
}

void App::drawSettings() {
  const char* title = page_ == Page::Sound ? tr("Ton", "Sound") : page_ == Page::Display ? tr("Anzeige", "Display") : page_ == Page::Device ? tr("Gerät", "Device") : page_ == Page::Reset ? tr("Zurücksetzen", "Reset") : tr("Einstellungen", "Settings");
  if (page_ == Page::Reset) {
    int y = 58;
    const std::string text = tr("Das Gerät vergisst den Mac und alle Einstellungen. Danach musst du es am Kabel neu koppeln.", "The device forgets the Mac and all settings. After that you have to pair it again with the cable.");
    for (const auto& l : Canvas::wrap(font_body, text, W - 36)) c_.text(font_body, 18, y, l, kText), y += 20;
    button(10, H - 106, W - 20, 44, tr("Zurücksetzen", "Reset"), kRed, kWhite, kSetting + kResetNow * kParts);
    button(10, H - 54, W - 20, 44, tr("Abbrechen", "Cancel"), kBg, kText, kSetting + kBack * kParts);
  } else {
    const auto list = items();
    int content = 0;
    for (const auto& i : list) content += (i.kind == Item::Info ? 36 : kRow) + kGap;
    int y = kTop - scrolled(content, kTop, H);
    c_.clip(kTop, H);
    for (const auto& i : list) {
      const int h = i.kind == Item::Info ? 36 : kRow, id = kSetting + i.id * kParts;
      const int mid = y + h / 2, line = mid - Canvas::lineHeight(font_body) / 2;
      const bool down = pressed_ == id;
      c_.roundRect(10, y, W - 20, h, 10, down && i.kind != Item::Info && i.kind != Item::Step ? kLine : kSurface);
      const int labelW = Canvas::width(font_body, i.label);
      if (i.kind == Item::Act) c_.centered(font_strong, W / 2, line, i.label, kAccentText);
      else c_.text(font_body, 20, line, i.label, i.kind == Item::Info ? kMuted : kText);
      const auto value = [&](int right, Color c) {
        const std::string v = Canvas::fit(font_small, i.value, right - 28 - labelW);
        c_.text(font_small, right - Canvas::width(font_small, v), mid - Canvas::lineHeight(font_small) / 2, v, c);
      };
      if (i.kind == Item::Info) value(W - 20, kText);
      if (i.kind == Item::Pick) value(W - 20, kAccentText);
      if (i.kind == Item::Go) {
        value(W - 38, kMuted);
        chevron(W - 26, mid, kMuted);
      }
      if (i.kind == Item::Toggle) {
        c_.roundRect(W - 56, mid - 11, 38, 22, 11, i.on ? kAccent : kLine);
        c_.circle(i.on ? W - 29 : W - 45, mid, 8, kWhite);
      }
      if (i.kind == Item::Step) {
        for (const int part : {kDown, kUp}) {
          const int x = part == kUp ? kPlus : kMinus;
          c_.roundRect(x, y + 4, kStep, h - 8, 8, pressed_ == id + part ? kLaptopEdge : kLine);
          c_.taper(x + 14, mid, 1.2f, x + kStep - 14, mid, 1.2f, kText);
          if (part == kUp) c_.taper(x + kStep / 2, mid - 5, 1.2f, x + kStep / 2, mid + 5, 1.2f, kText);
          hit(x - 4, y - kGap / 2, kStep + 8, h + kGap, id + part);
        }
        c_.centered(font_small, (kMinus + kStep + kPlus) / 2, mid - Canvas::lineHeight(font_small) / 2, i.value, kText);
      } else if (i.kind != Item::Info) {
        hit(10, y - kGap / 2, W - 20, h + kGap, id);
      }
      y += h + kGap;
    }
    c_.clip();
  }
  // Painted last: what scrolled below the head cannot be tapped there
  chevronBack(20, 18, pressed_ == kSetting + kBack * kParts ? kText : kMuted);
  c_.text(font_title, 36, 9, title, kText);
  if (session_.link() == Link::Connected) c_.text(font_small, W - kPad - Canvas::width(font_small, clock_), 14, clock_, kMuted);
  hit(0, 0, W, kTop - 2, kSetting + kBack * kParts);
}

void App::chevronBack(float x, float y, Color c) {
  c_.taper(x + 3, y - 6, 1.5f, x - 3, y, 1.5f, c);
  c_.taper(x - 3, y, 1.5f, x + 3, y + 6, 1.5f, c);
}
}  // namespace buddy
