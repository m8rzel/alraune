// Freenove FNK0104B (2.8", 240x320): ILI9341 over SPI, touch FT6336, codec ES8311. Built, but not yet tried on the device.
// Pins from the maker's repo (Freenove_ESP32_S3_Display, commit 90004f87): TFT_eSPI setup FNK0104AB_2.8_240x320_ILI9341,
// Sketch_07.2_Echo and the ES3C28P data sheet.
#include <Arduino.h>
#include <screen_size.h>

#include <LovyanGFX.hpp>

#include "board.h"

namespace {
constexpr int kLcdSck = 12, kLcdMosi = 11, kLcdMiso = 13, kLcdCs = 10, kLcdDc = 46, kLcdLight = 45;
constexpr int kSda = 16, kScl = 15, kTouchInt = 17, kTouchRst = 18;

class Panel : public lgfx::LGFX_Device {
 public:
  Panel() {
    auto b = bus_.config();
    b.spi_host = SPI2_HOST;
    b.spi_mode = 0;
    b.freq_write = 40000000;
    b.freq_read = 16000000;
    b.spi_3wire = false;
    b.use_lock = true;
    b.dma_channel = SPI_DMA_CH_AUTO;
    b.pin_sclk = kLcdSck;
    b.pin_mosi = kLcdMosi;
    b.pin_miso = kLcdMiso;
    b.pin_dc = kLcdDc;
    bus_.config(b);
    panel_.setBus(&bus_);
    auto p = panel_.config();
    p.pin_cs = kLcdCs;
    p.pin_rst = -1;  // tied to the reset of the chip
    p.pin_busy = -1;
    p.panel_width = BUDDY_WIDTH;
    p.panel_height = BUDDY_HEIGHT;
    p.readable = true;
    p.invert = true;
    p.rgb_order = false;
    p.bus_shared = false;
    p.offset_rotation = 6;  // mirrored otherwise
    panel_.config(p);
    auto l = light_.config();
    l.pin_bl = kLcdLight;
    l.invert = false;
    l.freq = 12000;
    l.pwm_channel = 7;
    light_.config(l);
    panel_.setLight(&light_);
    auto t = touch_.config();
    t.x_min = 0;
    t.x_max = BUDDY_WIDTH - 1;
    t.y_min = 0;
    t.y_max = BUDDY_HEIGHT - 1;
    t.pin_int = kTouchInt;
    t.pin_rst = kTouchRst;
    t.bus_shared = false;
    t.offset_rotation = 0;
    t.i2c_port = 0;
    t.i2c_addr = 0x38;
    t.pin_sda = kSda;
    t.pin_scl = kScl;
    t.freq = 400000;
    touch_.config(t);
    panel_.setTouch(&touch_);
    setPanel(&panel_);
  }

 private:
  lgfx::Panel_ILI9341_2 panel_;
  lgfx::Bus_SPI bus_;
  lgfx::Light_PWM light_;
  lgfx::Touch_FT5x06 touch_;
};

Panel lcd;
}  // namespace

namespace board {
const char* const name = "fnk0104b";
const AudioPins audio = {4, 5, 7, 8, 6, 1};
const int rgb = 42;
const int battery = 9;

bool begin() {
  if (!lcd.init()) return false;
  lcd.setRotation(0);
  lcd.setBrightness(0);
  return true;
}
uint16_t* allocate() {
  constexpr size_t size = BUDDY_WIDTH * BUDDY_HEIGHT * 2;
  auto* p = heap_caps_malloc(size, MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA);
  return static_cast<uint16_t*>(p ? p : heap_caps_malloc(size, MALLOC_CAP_SPIRAM));
}
void show(const uint16_t* pixels) { lcd.pushImage(0, 0, BUDDY_WIDTH, BUDDY_HEIGHT, reinterpret_cast<const lgfx::rgb565_t*>(pixels)); }
void backlight(int percent) { lcd.setBrightness(uint8_t(percent * 255 / 100)); }
bool touch(int& x, int& y) {
  lgfx::touch_point_t p;
  if (lcd.getTouchRaw(&p) == 0) return false;
  x = p.x;
  y = p.y;
  return true;
}
bool i2cWrite(uint8_t address, uint8_t reg, uint8_t value) {
  const uint8_t data[] = {reg, value};
  return lgfx::i2c::transactionWrite(0, address, data, 2, 400000).has_value();
}
}  // namespace board
