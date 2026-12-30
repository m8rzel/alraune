// Everything the display shows and what a tap does. Runs unchanged on the board and in the simulator.
#pragma once
#include <string>
#include <vector>

#include "canvas.h"
#include "mascot.h"
#include "session.h"
#include "settings.h"

namespace buddy {
enum class Touch { Down, Move, Up };
enum class Tab { Home, Threads, Limits, Talk };

struct Light {
  uint8_t r = 0, g = 0, b = 0;
};

/** Name of the app as it is written on the display. */
constexpr const char* kProduct = "Alraune";

class App {
 public:
  App(Platform& platform, Canvas& canvas);
  void begin(uint32_t now);
  void feed(const char* data, size_t n, uint32_t now, Way way = Way::Cable) { now_ = now, (way == Way::Air ? air_ : cable_).feed(data, n, now); }
  void airClosed(uint32_t now) { now_ = now, air_.lost(); }
  /** New state of the Wi-Fi. */
  void wifi(const Wifi& w, uint32_t now);
  /** Should there be a connection without a cable right now? */
  bool wantsAir() const { return settings_.wifi && !key_.empty() && address_.known() && cable_.link() != Link::Connected && cable_.link() != Link::Code && !restartAt_; }
  bool connected(Way way) const { return (way == Way::Air ? air_ : cable_).link() == Link::Connected; }
  std::string tlsIdentity() const { return air_.tlsIdentity(); }
  std::string tlsKey() const { return air_.tlsKey(); }
  const MacAddress& address() const { return address_; }
  void tick(uint32_t now);
  void touch(Touch kind, int x, int y, uint32_t now);
  /** Samples from the microphone while platform.record(true) applies. */
  void audio(const int16_t* samples, size_t n);
  /** Reading of the battery, every few seconds. usb = cable to a computer. */
  void power(int millivolts, bool usb, uint32_t now);
  /** Paints if something changed or moves; false = the picture is still current. */
  bool draw(uint32_t now);
  /** Status LED: breathes amber while a card waits. */
  Light light(uint32_t now) const;
  /** Backlight in percent: dimmed when nobody needs it, 0 = off. */
  int brightness(uint32_t now) const;

 private:
  struct Row {
    char mark;
    std::string text;
  };
  struct Window {
    std::string label, at;
    int left;
  };
  struct Account {
    std::string initials, name, read;
    std::vector<Window> windows;
  };
  struct Named {
    std::string key, name;
  };
  struct Project {
    std::string key, name, letters, icon;
    Color bg, fg;
  };
  /** Place of one icon in pixels_, by the name of its content. */
  struct Slot {
    std::string icon;
    uint32_t used = 0;
  };
  struct Card {
    std::string key, title, text;
    bool permission = false, readOnly = true;
    std::vector<Named> options;
    int more = 0;
  };
  /** Something that can be tapped in the picture last drawn. */
  struct Hit {
    float x, y, w, h;
    int id;
  };
  enum Id { kNone, kTab, kLater = 10, kMic, kVoiceSend, kVoiceCancel, kVoiceOk, kOpenCards, kGear, kProject = 40, kOption = 100, kSetting = 1000 };
  /** Below this the battery is called low. */
  static constexpr int kLow = 15, kPad = 14;
  enum class Page { None, Menu, Sound, Display, Device, Reset, Wifi, Network, Keys };
  /** Things in the settings that can be tapped. */
  enum What { kBack, kPageSound, kPageDisplay, kPageDevice, kPageReset, kResetNow, kRestart, kTest, kVolume, kMute, kToneQuestion, kToneDone, kToneError, kQuiet, kQuietFrom, kQuietTo, kBright, kOff, kCable, kLanguage, kPageWifi, kWifi, kScan, kJoin, kForgetNetwork, kNetwork = 100, kKey = 200 };
  /** Ways to tap a row: itself, minus, plus. */
  static constexpr int kDown = 1, kUp = 2, kParts = 4;
  /** One row: opens a page, switch, minus and plus, next choice, does something, only shows. */
  struct Item {
    enum Kind { Go, Toggle, Step, Pick, Act, Info, Note, Net } kind;
    int id;
    std::string label, value;
    bool on = false;
    int bars = 0;
  };

  void message(JsonDocument& m);
  void link();
  /** The one that is shown: the cable first. */
  const Session& session() const { return !connected(Way::Cable) && cable_.link() != Link::Code && connected(Way::Air) ? air_ : cable_; }
  Session& session() { return const_cast<Session&>(static_cast<const App*>(this)->session()); }
  void forget();
  void release(int id);
  void simple(const char* type, const char* field = nullptr, const std::string& value = "");
  void projects(JsonDocument& m);
  void icon(JsonDocument& m);
  void askForIcon();
  const uint16_t* pixelsOf(const std::string& icon);
  /** Moves the strip so that the chosen project is in the middle. */
  void center();
  bool chosenInView() const;
  void startTalking();
  void stopTalking();
  void silence();
  bool cardOpen() const { return !card_.key.empty(); }
  bool talking() const { return voice_ == "listen" || starting_; }
  Mood mood() const;
  const char* tr(const char* de, const char* en) const { return german() ? de : en; }
  bool german() const { return settings_.language == Language::Mac ? german_ : settings_.language == Language::German; }
  /** Nobody touched it for a while and nothing woke it. */
  bool dimmed(uint32_t now) const;
  bool asleep(uint32_t now) const;

  std::vector<Item> items() const;
  std::string batteryText() const;
  void open(Page p);
  void tapSetting(int id);
  void changed();
  void report();
  void reportPower();
  void play(Sound s);
  void reset();
  void toast(const std::string& text, bool ok);
  void drawSettings();
  std::vector<Item> wifiItems() const;
  std::string problemText() const;
  std::string wifiText() const;
  void reportWifi();
  void wipeTyped();
  void tapWifi(int what);
  void tapKey(int key);
  void drawBars(float right, float mid, int bars);
  void drawKeys();
  void drawGear();
  /** Returns where the next thing to the left may end. */
  int drawBattery(int right, int y);
  void chevronBack(float x, float y, Color c);

  void drawLink(float t);
  void drawHome(float t);
  void drawThreads();
  void drawLimits();
  void drawTalk(float t);
  void drawProjects(bool free);
  void drawCard(float t);
  void drawHeader(const std::string& title);
  void chevron(float x, float y, Color c);
  void drawTabs();
  void drawToast(uint32_t now);
  void button(float x, float y, float w, float h, const std::string& label, Color fill, Color ink, int id);
  void hit(float x, float y, float w, float h, int id) { hits_.push_back({x, y, w, h, id}); }
  int hitAt(int x, int y) const;
  /** Scrolls the area y0 … y1 with content of this height; returns the offset to subtract. */
  int scrolled(int content, int y0, int y1);

  Platform& platform_;
  Canvas& c_;
  std::string key_;
  Session cable_, air_;
  bool german_ = true, dirty_ = true, recording_ = false, starting_ = false, latched_ = false, moved_ = false;
  Tab tab_ = Tab::Home;
  std::string clock_, mood_ = "sleep", voice_, voiceKey_, voiceText_, voiceName_, toast_;
  int run_ = 0, wait_ = 0, done_ = 0;
  std::vector<Row> threads_;
  std::vector<Account> limits_;
  std::vector<Project> projects_;
  // Icons survive a lost connection (not a restart), so that only new ones are sent again. They are shown only together with
  // the list of projects, which does not survive it
  std::vector<Slot> slots_;
  std::vector<uint16_t> pixels_;
  std::vector<std::string> missing_;
  std::string asked_;
  uint32_t askedAt_ = 0, uses_ = 0;
  float strip_ = 0, stripFrom_ = 0, stripMax_ = 0;
  bool sliding_ = false;
  std::string project_;
  Card card_;
  std::string sentCard_;
  std::vector<Hit> hits_;
  int pressed_ = kNone, downX_ = 0, downY_ = 0, scroll_ = 0, scrollFrom_ = 0, scrollMax_ = 0;
  uint32_t now_ = 0, start_ = 0, downAt_ = 0, touchedAt_ = 0, drawnAt_ = 0, toastUntil_ = 0, sentUntil_ = 0, thinkUntil_ = 0, startingAt_ = 0, wokenAt_ = 0;
  bool toastOk_ = true;
  Settings settings_;
  Battery battery_;
  Page page_ = Page::None;
  std::string mac_;
  Wifi wifi_;
  MacAddress address_;
  /** Network the page is about, password as far as typed, keys shown. */
  std::string chosen_, typed_, wifiSent_;
  int layer_ = 0;
  Sound lastSound_ = Sound::Test;
  bool unsaved_ = false, played_ = false, lowTold_ = false;
  Link linkShown_ = Link::Waiting;
  const Session* sessionShown_ = nullptr;
  uint32_t sentAt_ = 0;
  uint32_t pageAt_ = 0, savedAt_ = 0, playedAt_ = 0, restartAt_ = 0;
};
}  // namespace buddy
