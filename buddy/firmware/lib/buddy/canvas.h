// Small anti-aliased painter on an RGB565 buffer: shapes as distance functions, text from fonts.cpp.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

#include "fonts.h"
#include "screen_size.h"

namespace buddy {
/** Pixels of the display. */
constexpr int PW = BUDDY_WIDTH, PH = BUDDY_HEIGHT;
/** Pixels per unit. All coordinates of the painter are units: the display is always 240 wide. */
constexpr float kScale = PW / 240.0f;
constexpr int W = 240, H = PH * 240 / PW;
inline float norm(float x, float y) { return std::sqrt(x * x + y * y); }
using Color = uint32_t;  // 0xRRGGBB
inline uint16_t pack(Color c) { return uint16_t((c >> 8 & 0xF800) | (c >> 5 & 0x07E0) | (c >> 3 & 0x001F)); }

class Canvas {
 public:
  /** The board swaps the bytes for the display bus when it sends. */
  explicit Canvas(uint16_t* px) : px_(px) {}
  uint16_t* pixels() { return px_; }

  void clear(Color c);
  /** Only units y0 … y1-1 are painted. */
  void clip(int y0 = 0, int y1 = H) {
    top_ = std::clamp(int(std::lround(y0 * kScale)), 0, PH);
    bottom_ = std::clamp(int(std::lround(y1 * kScale)), 0, PH);
  }
  /** One pixel, not a unit. */
  void blend(int x, int y, Color c, float a);
  void rect(int x, int y, int w, int h, Color c);
  void roundRect(float x, float y, float w, float h, float r, Color c);
  void frame(float x, float y, float w, float h, float r, float line, Color c);
  void circle(float x, float y, float r, Color c, float alpha = 1);
  void ring(float x, float y, float r, float line, Color c, float alpha = 1);
  /** Line with round ends, r0 thick at the start and r1 at the end. */
  void taper(float x0, float y0, float r0, float x1, float y1, float r1, Color c);
  /** Finished pixels, w x h of them (not units), top left corner at pixel x, y. alpha < 1 lets the background through. */
  void image(int x, int y, int w, int h, const uint16_t* data, float alpha = 1);
  /** Arc (degrees, clockwise from the right) with round ends. */
  void arc(float x, float y, float r, float line, float from, float to, Color c);
  /** Pointed leaf from its base in a direction (degrees, 0 = up, clockwise). */
  void leaf(float x, float y, float angle, float length, float width, Color c);

  /** Paints where f(x, y) < 0, f being the distance to the edge in units. */
  template <class F>
  void shape(float x0, float y0, float x1, float y1, Color c, F f, float alpha = 1) {
    const int l = std::max(0, int(std::floor(x0 * kScale)) - 1), r = std::min(PW - 1, int(std::ceil(x1 * kScale)) + 1);
    const int t = std::max(top_, int(std::floor(y0 * kScale)) - 1), b = std::min(bottom_ - 1, int(std::ceil(y1 * kScale)) + 1);
    // Most tiles lie entirely inside or outside; the distance at their middle tells. Only those on the edge go pixel by pixel
    constexpr int kTile = 8;
    constexpr float kReach = kTile * 0.70711f + 0.5f;
    for (int ty = t; ty <= b; ty += kTile)
      for (int tx = l; tx <= r; tx += kTile) {
        const float mid = f((tx + kTile / 2) / kScale, (ty + kTile / 2) / kScale) * kScale;
        if (mid >= kReach) continue;
        const int ye = std::min(ty + kTile - 1, b), xe = std::min(tx + kTile - 1, r);
        if (mid <= -kReach && alpha >= 1) {
          for (int y = ty; y <= ye; y++) std::fill(px_ + y * PW + tx, px_ + y * PW + xe + 1, pack(c));
          continue;
        }
        for (int y = ty; y <= ye; y++)
          for (int x = tx; x <= xe; x++) {
            const float d = f((x + 0.5f) / kScale, (y + 0.5f) / kScale) * kScale;
            if (d < 0.5f) blend(x, y, c, std::min(1.0f, 0.5f - d) * alpha);
          }
      }
  }

  /** y = top of the line. Returns the x after the text. */
  int text(const Font& f, int x, int y, const std::string& s, Color c);
  void centered(const Font& f, int cx, int y, const std::string& s, Color c) { text(f, cx - width(f, s) / 2, y, s, c); }
  static int width(const Font& f, const std::string& s);
  static int lineHeight(const Font& f) { return int(std::lround(f.height / kScale)); }
  /** One line, with … if it is too wide. */
  static std::string fit(const Font& f, const std::string& s, int w);
  /** Breaks at spaces, inside overlong words anywhere. maxLines > 0 ends with …. */
  static std::vector<std::string> wrap(const Font& f, const std::string& s, int w, int maxLines = 0);

 private:
  uint16_t* px_;
  int top_ = 0, bottom_ = PH;
};
}  // namespace buddy
