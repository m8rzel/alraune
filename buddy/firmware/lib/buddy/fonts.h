#pragma once
#include <cstdint>
namespace buddy {
struct Glyph {
  uint16_t cp;
  uint32_t offset;
  uint8_t w, h;
  int8_t x;
  int8_t y;
  /** Advance in sixteenths of a pixel. */
  uint16_t advance;
};
struct Font {
  const uint8_t* data;
  const Glyph* glyphs;
  uint16_t count;
  uint8_t ascent, height;
};
extern const Font font_small, font_body, font_strong, font_title, font_code;
}  // namespace buddy
