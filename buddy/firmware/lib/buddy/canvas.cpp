#include "canvas.h"

namespace buddy {
namespace {
constexpr float kRad = 3.14159265f / 180;

/** Next code point of a UTF-8 text; '?' for anything invalid. */
uint32_t next(const std::string& s, size_t& i) {
  const uint8_t a = s[i++];
  if (a < 0x80) return a;
  const int more = a >= 0xF0 ? 3 : a >= 0xE0 ? 2 : a >= 0xC0 ? 1 : -1;
  if (more < 0) return '?';
  uint32_t cp = a & (0x3F >> more);
  for (int k = 0; k < more; k++) {
    if (i >= s.size() || (uint8_t(s[i]) & 0xC0) != 0x80) return '?';
    cp = cp << 6 | (uint8_t(s[i++]) & 0x3F);
  }
  return cp;
}

const Glyph* glyph(const Font& f, uint32_t cp) {
  int lo = 0, hi = f.count - 1;
  while (lo <= hi) {
    const int mid = (lo + hi) / 2;
    if (f.glyphs[mid].cp == cp) return &f.glyphs[mid];
    if (f.glyphs[mid].cp < cp) lo = mid + 1;
    else hi = mid - 1;
  }
  return cp == '?' ? nullptr : glyph(f, '?');
}
float segment(float px, float py, float x0, float y0, float x1, float y1, float& h) {
  const float dx = x1 - x0, dy = y1 - y0, len = dx * dx + dy * dy;
  h = len > 0 ? std::clamp(((px - x0) * dx + (py - y0) * dy) / len, 0.0f, 1.0f) : 0;
  return norm(px - x0 - h * dx, py - y0 - h * dy);
}
float box(float px, float py, float x, float y, float w, float h, float r) {
  const float qx = std::fabs(px - x - w / 2) - w / 2 + r, qy = std::fabs(py - y - h / 2) - h / 2 + r;
  return norm(std::max(qx, 0.0f), std::max(qy, 0.0f)) + std::min(std::max(qx, qy), 0.0f) - r;
}
}  // namespace

void Canvas::clear(Color c) { std::fill(px_, px_ + PW * PH, pack(c)); }

void Canvas::blend(int x, int y, Color c, float a) {
  if (x < 0 || x >= PW || y < top_ || y >= bottom_ || a <= 0) return;
  uint16_t& p = px_[y * PW + x];
  if (a >= 1) {
    p = pack(c);
    return;
  }
  const int k = int(a * 256);
  const int r = (p >> 11) << 3, g = (p >> 5 & 63) << 2, b = (p & 31) << 3;
  const int nr = r + ((int(c >> 16 & 255) - r) * k >> 8), ng = g + ((int(c >> 8 & 255) - g) * k >> 8), nb = b + ((int(c & 255) - b) * k >> 8);
  p = pack(Color(nr) << 16 | Color(ng) << 8 | Color(nb));
}

void Canvas::image(int x, int y, int w, int h, const uint16_t* data, float alpha) {
  const int l = std::max(0, -x), r = std::min(w, PW - x);
  if (l >= r) return;
  for (int j = std::max(0, top_ - y); j < std::min(h, bottom_ - y); j++) {
    const uint16_t* from = data + j * w;
    if (alpha >= 1) {
      std::copy(from + l, from + r, px_ + (y + j) * PW + x + l);
      continue;
    }
    for (int i = l; i < r; i++) blend(x + i, y + j, Color(from[i] >> 11) << 19 | Color(from[i] >> 5 & 63) << 10 | Color(from[i] & 31) << 3, alpha);
  }
}

void Canvas::rect(int x, int y, int w, int h, Color c) {
  const uint16_t v = pack(c);
  const auto edge = [](int u) { return int(std::lround(u * kScale)); };
  for (int j = std::max(edge(y), top_); j < std::min(edge(y + h), bottom_); j++)
    for (int i = std::max(edge(x), 0); i < std::min(edge(x + w), PW); i++) px_[j * PW + i] = v;
}
void Canvas::roundRect(float x, float y, float w, float h, float r, Color c) {
  if (w <= 0 || h <= 0) return;
  r = std::min({r, w / 2, h / 2});
  shape(x, y, x + w, y + h, c, [=](float px, float py) { return box(px, py, x, y, w, h, r); });
}
void Canvas::frame(float x, float y, float w, float h, float r, float line, Color c) {
  shape(x, y, x + w, y + h, c, [=](float px, float py) {
    const float d = box(px, py, x, y, w, h, r);
    return std::max(d, -d - line);
  });
}
void Canvas::circle(float x, float y, float r, Color c, float alpha) {
  shape(x - r, y - r, x + r, y + r, c, [=](float px, float py) { return norm(px - x, py - y) - r; }, alpha);
}
void Canvas::ring(float x, float y, float r, float line, Color c, float alpha) {
  const float o = r + line / 2;
  shape(x - o, y - o, x + o, y + o, c, [=](float px, float py) { return std::fabs(norm(px - x, py - y) - r) - line / 2; }, alpha);
}
void Canvas::taper(float x0, float y0, float r0, float x1, float y1, float r1, Color c) {
  const float r = std::max(r0, r1);
  shape(std::min(x0, x1) - r, std::min(y0, y1) - r, std::max(x0, x1) + r, std::max(y0, y1) + r, c, [=](float px, float py) {
    float h;
    const float d = segment(px, py, x0, y0, x1, y1, h);
    return d - (r0 + (r1 - r0) * h);
  });
}
void Canvas::arc(float x, float y, float r, float line, float from, float to, Color c) {
  const float mid = (from + to) / 2 * kRad, half = (to - from) / 2 * kRad;
  const float cm = std::cos(mid), sm = std::sin(mid), ce = std::cos(half), se = std::sin(half), o = r + line;
  shape(x - o, y - o, x + o, y + o, c, [=](float px, float py) {
    // Turned so that the arc lies symmetrically around the x axis
    const float dx = px - x, dy = py - y, ax = dx * cm + dy * sm, ay = std::fabs(dy * cm - dx * sm);
    const bool inside = std::atan2(ay, ax) <= half;
    return (inside ? std::fabs(norm(ax, ay) - r) : norm(ax - r * ce, ay - r * se)) - line / 2;
  });
}
void Canvas::leaf(float x, float y, float angle, float length, float width, Color c) {
  // Lens of two circles through base and tip
  const float a = angle * kRad, ux = std::sin(a), uy = -std::cos(a), hl = length / 2, hw = width / 2;
  const float d = (hl * hl - hw * hw) / (2 * hw), r = d + hw, mx = x + ux * hl, my = y + uy * hl;
  const float bx = std::fabs(ux) * hl + std::fabs(uy) * hw + 1, by = std::fabs(uy) * hl + std::fabs(ux) * hw + 1;
  shape(mx - bx, my - by, mx + bx, my + by, c, [=](float px, float py) {
    const float dx = px - mx, dy = py - my, along = dx * ux + dy * uy, across = std::fabs(dx * uy - dy * ux);
    return norm(along, across + d) - r;
  });
}

int Canvas::text(const Font& f, int x, int y, const std::string& s, Color c) {
  int pos = int(std::lround(x * kScale)) * 16;
  const int top = int(std::lround(y * kScale));
  for (size_t i = 0; i < s.size();) {
    const Glyph* g = glyph(f, next(s, i));
    if (!g) continue;
    const uint8_t* d = f.data + g->offset;
    const int gx = (pos + 8) / 16 + g->x, gy = top + g->y;
    if (gy < bottom_ && gy + g->h > top_)
      for (int j = 0, n = 0; j < g->h; j++)
        for (int k = 0; k < g->w; k++, n++) {
          const int v = n & 1 ? d[n >> 1] & 15 : d[n >> 1] >> 4;
          if (v) blend(gx + k, gy + j, c, v / 15.0f);
        }
    pos += g->advance;
  }
  return int(std::ceil(pos / 16.0f / kScale));
}

int Canvas::width(const Font& f, const std::string& s) {
  int w = 0;
  for (size_t i = 0; i < s.size();)
    if (const Glyph* g = glyph(f, next(s, i))) w += g->advance;
  return int(std::ceil(w / 16.0f / kScale));
}

std::string Canvas::fit(const Font& f, const std::string& s, int w) {
  if (width(f, s) <= w) return s;
  std::string best;
  for (size_t i = 0; i < s.size();) {
    next(s, i);
    const std::string part = s.substr(0, i);
    if (width(f, part + "…") > w) break;
    best = part;
  }
  while (!best.empty() && best.back() == ' ') best.pop_back();
  return best + "…";
}

std::vector<std::string> Canvas::wrap(const Font& f, const std::string& s, int w, int maxLines) {
  std::vector<std::string> out;
  size_t at = 0;
  while (at < s.size()) {
    size_t end = at, space = 0;
    for (size_t i = at; i < s.size();) {
      size_t j = i;
      const uint32_t cp = next(s, j);
      if (cp == ' ') space = i;
      if (width(f, s.substr(at, j - at)) > w) break;
      end = i = j;
    }
    if (end == at) next(s, end);
    if (end < s.size() && space > at) end = space;
    if (maxLines > 0 && int(out.size()) == maxLines - 1 && end < s.size()) {
      out.push_back(fit(f, s.substr(at), w));
      return out;
    }
    out.push_back(s.substr(at, end - at));
    at = end;
    while (at < s.size() && s[at] == ' ') at++;
  }
  return out;
}
}  // namespace buddy
