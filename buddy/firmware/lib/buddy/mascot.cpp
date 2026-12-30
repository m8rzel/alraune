#include "mascot.h"

#include "palette.h"

namespace buddy {
namespace {
constexpr float kTau = 6.2831853f;
float smin(float a, float b, float k) {
  const float h = std::max(k - std::fabs(a - b), 0.0f) / k;
  return std::min(a, b) - h * h * k * 0.25f;
}
struct Limb {
  float x0, y0, r0, x1, y1, r1;
  float distance(float px, float py) const {
    const float dx = x1 - x0, dy = y1 - y0;
    const float h = std::clamp(((px - x0) * dx + (py - y0) * dy) / (dx * dx + dy * dy), 0.0f, 1.0f);
    return norm(px - x0 - h * dx, py - y0 - h * dy) - (r0 + (r1 - r0) * h);
  }
};
}  // namespace

void drawMascot(Canvas& c, float x, float y, float s, Mood mood, float t, Color background) {
  const bool sleep = mood == Mood::Sleep, cheer = mood == Mood::Cheer, work = mood == Mood::Work, wave = mood == Mood::Wave;
  const float breath = std::sin(t * (sleep ? 1.4f : 2.4f));
  const float hop = cheer ? std::fabs(std::sin(t * 5.2f)) * 13 : 0;
  const float ground = 62;
  // Asleep it sits in the ground up to its cheeks
  const float drop = sleep ? 38 + breath * 1.2f : -hop;
  const float sway = (sleep ? 1.5f : wave ? 5 : cheer ? 8 : 3) * std::sin(t * (cheer ? 10.4f : wave ? 5 : 1.7f));
  const Color leaves = sleep ? kLeafSleep : wave ? kAmber : mood == Mood::Idle ? kLeaf : kGreen;
  const auto X = [&](float v) { return x + v * s; };
  const auto Y = [&](float v) { return y + (v + drop) * s; };
  const auto G = [&](float v) { return y + v * s; };

  // Leaves behind the head
  const float droop = sleep ? 1.45f : 1;
  static const float angle[5] = {-62, 62, -31, 31, 0}, length[5] = {33, 33, 41, 41, 45};
  for (int i = 0; i < 5; i++) {
    const float a = std::clamp(angle[i] * droop, -104.0f, 104.0f) + sway * (0.6f + 0.2f * (i % 3));
    c.leaf(X(0), Y(-36), a, length[i] * s, 17 * s, leaves);
    // Midrib
    const float rad = a * kTau / 360, l0 = 12, l1 = length[i] - 11;
    c.taper(X(std::sin(rad) * l0), Y(-36 - std::cos(rad) * l0), 0.9f * s, X(std::sin(rad) * l1), Y(-36 - std::cos(rad) * l1), 0.5f * s, background);
  }

  // Body, legs and arms grow into each other like one root
  Limb left{-24, 6, 7, -43, 24, 3.2f}, right{24, 6, 7, 43, 24, 3.2f};
  if (work) {
    const float tap = std::sin(t * 13);
    left = {-23, 8, 7, -25, 31 + tap * 2.6f, 4.5f};
    right = {23, 8, 7, 25, 31 - tap * 2.6f, 4.5f};
  } else if (cheer) {
    const float w = std::sin(t * 10.4f) * 4;
    left = {-23, 0, 7, -46, -27 + w, 3.4f};
    right = {23, 0, 7, 46, -27 - w, 3.4f};
  } else if (wave) {
    const float a = std::sin(t * 7) * 0.42f;
    right = {23, 2, 7, 23 + std::sin(0.75f + a) * 34, 2 - std::cos(0.75f + a) * 36, 3.6f};
  } else if (mood == Mood::Idle) {
    left.y1 += breath;
    right.y1 += breath;
  }
  const float kick = cheer ? hop * 0.25f : 0;
  const Limb legL{-10, 34, 11, -16 - kick, 58, 4.5f}, legR{10, 34, 11, 16 + kick, 58, 4.5f};
  const float squash = 1 + breath * 0.012f;
  if (sleep) c.clip(0, int(G(ground - 18)));
  c.shape(X(-68), Y(-46), X(68), Y(66), kRoot, [&](float px, float py) {
    const float u = (px - x) / s, v = (py - y) / s - drop;
    float d = smin(norm(u, (v + 13) * squash) - 31, norm(u, v - 17) - 26, 18);
    d = smin(d, std::min(legL.distance(u, v), legR.distance(u, v)), 10);
    return smin(d, std::min(left.distance(u, v), right.distance(u, v)), 7) * s;
  });
  // Rings of the root
  c.arc(X(-12), Y(17), 9 * s, 1.6f * s, 100, 165, kRootLine);
  c.arc(X(11), Y(25), 9 * s, 1.6f * s, 20, 80, kRootLine);
  c.arc(X(8), Y(-34), 9 * s, 1.6f * s, 0, 65, kRootLine);

  // Face
  const float blink = std::fmod(t, 4.3f);
  const float look = work ? 3 : 0, side = mood == Mood::Idle ? std::sin(t * 0.7f) * 2.2f : 0;
  if (sleep) {
    c.arc(X(-12), Y(-13), 5 * s, 2.4f * s, 20, 160, kInk);
    c.arc(X(12), Y(-13), 5 * s, 2.4f * s, 20, 160, kInk);
    c.circle(X(0), Y(-2), (1.8f + breath * 0.5f) * s, kInk);
  } else if (cheer) {
    c.arc(X(-12), Y(-9), 5 * s, 2.6f * s, 200, 340, kInk);
    c.arc(X(12), Y(-9), 5 * s, 2.6f * s, 200, 340, kInk);
  } else {
    const float open = blink < 0.14f ? 0.7f : 4.8f;
    for (float e : {-12.0f, 12.0f}) c.taper(X(e + side), Y(-13 + look - open / 2), 3.1f * s, X(e + side), Y(-13 + look + open / 2), 3.1f * s, kInk);
  }
  if (cheer || wave) {
    // Open mouth: lower half of a disc
    const float mx = X(0), my = Y(-3), r = (cheer ? 7.5f : 6) * s;
    c.shape(mx - r, my, mx + r, my + r, kInk, [=](float px, float py) { return std::max(norm(px - mx, py - my) - r, my - py); });
  } else if (!sleep) {
    c.arc(X(side * 0.6f), Y(-7 + look * 0.6f), 6 * s, 2.3f * s, 35, 145, kInk);
  }
  c.clip();

  if (sleep) {
    // The bed
    const float g = G(ground - 18);
    c.taper(X(-58), g + 2, 2.5f * s, X(58), g + 2, 2.5f * s, kSoil);
    c.taper(X(-40), g + 12 * s, 1.6f * s, X(-14), g + 12 * s, 1.6f * s, kSoil);
    c.taper(X(12), g + 16 * s, 1.6f * s, X(36), g + 16 * s, 1.6f * s, kSoil);
    for (int i = 0; i < 3; i++) {
      const float p = std::fmod(t * 0.28f + i / 3.0f, 1.0f), a = std::sin(p * kTau / 2);
      const Font& f = p < 0.45f ? font_small : font_title;
      const auto mix = [&](int shift) { return Color(int(background >> shift & 255) + int((int(kMuted >> shift & 255) - int(background >> shift & 255)) * a)) << shift; };
      c.text(f, int(X(44 + p * 20)), int(G(-8 - p * 54)), "z", mix(16) | mix(8) | mix(0));
    }
  }
  if (work) {
    // Its laptop, seen from behind
    c.roundRect(X(-25), Y(22), 50 * s, 32 * s, 5 * s, kLaptop);
    c.taper(X(-31), Y(55), 2.4f * s, X(31), Y(55), 2.4f * s, kLaptopEdge);
    c.leaf(X(0), Y(45), 0, 14 * s, 7 * s, kGreen);
  }
  if (cheer)
    for (int i = 0; i < 14; i++) {
      const float p = std::fmod(t * 0.55f + i * 0.37f, 1.0f), u = std::fmod(i * 47.0f, 130.0f) - 65;
      static const Color paper[4] = {kGreen, kAmber, kAccent, kRoot};
      c.circle(X(u + std::sin(t * 3 + i) * 4), G(-92 + p * 150), 2.3f * s, paper[i % 4], 1 - p);
    }
}
}  // namespace buddy
