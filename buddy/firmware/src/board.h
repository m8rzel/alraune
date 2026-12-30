// What differs between the boards: display, touch, pins of the codec. One implementation per build target.
#pragma once
#include <cstdint>

namespace board {
extern const char* const name;
struct AudioPins {
  int mclk, bclk, ws, dout, din, amplifier;
};
extern const AudioPins audio;
extern const int rgb;
/** Voltage of the battery behind a divider of two equal resistors (schematic of the maker, Sketch_05.1). */
extern const int battery;

bool begin();
/** Whole picture, RGB565 as the painter writes it. Returns when the buffer may be painted again. */
void show(const uint16_t* pixels);
/** Memory for the picture. */
uint16_t* allocate();
void backlight(int percent);
/** Finger on the display, in pixels. */
bool touch(int& x, int& y);
/** One register of a device on the bus of the touch controller (codec). */
bool i2cWrite(uint8_t address, uint8_t reg, uint8_t value);
}  // namespace board
