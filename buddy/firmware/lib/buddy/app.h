// Everything the display shows and what a tap does. Runs unchanged on the board and in the simulator.
#pragma once
#include <string>
#include <vector>

#include "canvas.h"
#include "mascot.h"
#include "session.h"

namespace buddy {
enum class Touch { Down, Move, Up };
enum class Tab { Home, Threads, Limits, Talk };

struct Light {
  uint8_t r = 0, g = 0, b = 0;
};

class App {
 public:
  App(Platform& platform, Canvas& canvas);
  void begin(uint32_t now);
  void feed(const char* data, size_t n, uint32_t now) { session_.feed(data, n, now); }
  void tick(uint32_t now);
  void touch(Touch kind, int x, int y, uint32_t now);
  /** Samples from the microphone while platform.record(true) applies. */
  void audio(const int16_t* samples, size_t n);
  /** Paints if something changed or moves; false = the picture is still current. */
  bool draw(uint32_t now);
  /** Status LED: breathes amber while a card waits. */
  Light light(uint32_t now) const;
  /** Backlight in percent: dimmed when nobody needs it. */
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
  enum Id { kNone, kTab, kLater = 10, kMic, kVoiceSend, kVoiceCancel, kVoiceOk, kOpenCards, kProject = 40, kOption = 100 };

  void message(JsonDocument& m);
  void link(Link l);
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
  const char* tr(const char* de, const char* en) const { return german_ ? de : en; }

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
  Session session_;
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
};
}  // namespace buddy
