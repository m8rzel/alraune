// Freenove FNK0104N (3.5", 320x480, same as LCDWIKI ES3C35P): ST77922 over QSPI, touch ST7123, codec ES8311.
// Pins from the maker's schematic (Freenove_ESP32_S3_Display, commit 90004f87, Schematic/3.5inch_ESP32-S3_Display_Schematic.pdf).
// Start-up sequence from ESPHome (esphome/components/mipi_spi/models/lcdwiki.py, MIT, see buddy/THIRD_PARTY_NOTICES.md), which took
// it from LCDwiki's example for this board (Example_01_Simple_test). Bus format and touch registers tried on the device.
#include <Arduino.h>
#include <Wire.h>
#include <driver/spi_master.h>
#include <esp_heap_caps.h>
#include <screen_size.h>

#include <algorithm>
#include <cstring>

#include "board.h"

namespace {
constexpr int kCs = 10, kSck = 12, kD0 = 11, kD1 = 13, kD2 = 14, kD3 = 9, kLight = 41;
constexpr int kSda = 38, kScl = 39, kTouchRst = 48;
/** Registers with one data line, pixels with four. */
constexpr uint8_t kOpRegister = 0x02, kOpPixels = 0x32, kCaset = 0x2A, kRaset = 0x2B, kRamwr = 0x2C;
constexpr int kClockHz = 40000000;
constexpr uint8_t kTouch = 0x55;
constexpr uint16_t kTouchReport = 0x0010;  // 4 bytes, then up to 5 points of 7 bytes
constexpr int kPoints = 5;
/** Rows per transfer: the picture is in PSRAM and goes to the display through two small internal buffers. */
constexpr int kRows = 32;
static_assert(BUDDY_HEIGHT % kRows == 0, "whole blocks only");

struct Command {
  uint8_t reg;
  uint8_t length;
  uint8_t data[16];
};
// The sequence from ESPHome; SLPOUT, COLMOD, MADCTL, INVON and DISPON follow in begin()
const Command kInit[] = {
    {0xF1, 1, {0x00}},
    {0x60, 3, {0x00, 0x00, 0x00}},
    {0x65, 1, {0x80}},
    {0x79, 1, {0x06}},
    {0x7B, 3, {0x00, 0x08, 0x08}},
    {0x80, 11, {0x55, 0x62, 0x2F, 0x17, 0xF0, 0x52, 0x70, 0xD2, 0x52, 0x62, 0xEA}},
    {0x81, 4, {0x26, 0x52, 0x72, 0x27}},
    {0x84, 2, {0x92, 0x25}},
    {0x87, 6, {0x10, 0x10, 0x58, 0x00, 0x02, 0x3A}},
    {0x88, 15, {0x00, 0x00, 0x2C, 0x10, 0x04, 0x00, 0x00, 0x00, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00, 0x06}},
    {0x89, 3, {0x00, 0x00, 0x00}},
    {0x8A, 11, {0x13, 0x00, 0x2C, 0x00, 0x00, 0x2C, 0x10, 0x10, 0x00, 0x3E, 0x19}},
    {0x8B, 9, {0x15, 0xB1, 0xB1, 0x44, 0x96, 0x2C, 0x10, 0x97, 0x8E}},
    {0x8C, 13, {0x1D, 0xB1, 0xB1, 0x44, 0x96, 0x2C, 0x10, 0x50, 0x0F, 0x01, 0xC5, 0x12, 0x09}},
    {0x8D, 1, {0x0C}},
    {0x8E, 6, {0x33, 0x01, 0x0C, 0x13, 0x01, 0x01}},
    {0xB3, 2, {0x00, 0x30}},
    {0x71, 1, {0xD0}},
    {0x66, 2, {0x02, 0x3F}},
    {0xBE, 3, {0x26, 0x00, 0x9D}},
    {0x70, 12, {0x01, 0xA6, 0x11, 0x40, 0xE0, 0x00, 0x11, 0x60, 0x11, 0x00, 0x00, 0x1A}},
    {0x90, 9, {0x04, 0x04, 0x55, 0x74, 0x00, 0x40, 0x43, 0x2D, 0x2D}},
    {0x91, 9, {0x04, 0x04, 0x55, 0x75, 0x00, 0x40, 0x42, 0x2D, 0x2D}},
    {0x92, 10, {0x04, 0x44, 0x55, 0xC0, 0x06, 0x00, 0x07, 0x05, 0x90, 0x2D}},
    {0x93, 10, {0x04, 0x43, 0x11, 0x00, 0x00, 0x00, 0x00, 0x05, 0x90, 0x2D}},
    {0x94, 6, {0x00, 0x00, 0x00, 0x00, 0x00, 0x00}},
    {0x95, 5, {0x96, 0x16, 0x00, 0x00, 0xFF}},
    {0x96, 12, {0x44, 0x53, 0x03, 0x12, 0x23, 0x24, 0x06, 0x05, 0x9A, 0x2D, 0x00, 0x44}},
    {0x97, 12, {0x44, 0x53, 0x47, 0x56, 0x20, 0x20, 0x02, 0x01, 0x9A, 0x2D, 0x00, 0x44}},
    {0xBA, 5, {0x55, 0x9A, 0x2D, 0x9A, 0x2D}},
    {0x9A, 7, {0x40, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00}},
    {0x9B, 7, {0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00}},
    {0x9C, 13, {0x5C, 0x12, 0x00, 0x00, 0x10, 0x12, 0x00, 0x00, 0x10, 0x02, 0x00, 0x00, 0x00}},
    {0x9D, 8, {0x8A, 0x51, 0x00, 0x00, 0x00, 0x80, 0x1E, 0x01}},
    {0x9E, 7, {0x51, 0x00, 0x00, 0x00, 0x80, 0x1E, 0x01}},
    {0xB4, 12, {0x1D, 0x1C, 0x1E, 0x0B, 0x14, 0x02, 0x13, 0x09, 0x1E, 0x00, 0x1E, 0x10}},
    {0xB5, 12, {0x1D, 0x1C, 0x1E, 0x0A, 0x15, 0x03, 0x11, 0x08, 0x1E, 0x01, 0x1E, 0x12}},
    {0xB6, 7, {0x77, 0x77, 0x00, 0x0A, 0xFF, 0x0A, 0xFF}},
    {0x86, 14, {0xC6, 0x04, 0xB1, 0x02, 0x58, 0x12, 0x58, 0x0C, 0x13, 0x01, 0xA5, 0x00, 0xA5, 0xA5}},
    {0xB7, 16, {0x07, 0x0A, 0x0E, 0x06, 0x05, 0x03, 0x2B, 0x03, 0x03, 0x42, 0x07, 0x10, 0x10, 0x2E, 0x3F, 0x0D}},
    {0xB8, 16, {0x07, 0x0A, 0x0D, 0x05, 0x05, 0x02, 0x2B, 0x02, 0x03, 0x42, 0x06, 0x10, 0x0F, 0x2E, 0x3F, 0x0D}},
    {0xB9, 2, {0x23, 0x23}},
    {0xBF, 6, {0x10, 0x14, 0x14, 0x0B, 0x0B, 0x0B}},
    {0xF2, 1, {0x00}},
    {0x73, 5, {0x04, 0xDA, 0x12, 0x54, 0x47}},
    {0x77, 5, {0x6B, 0x5B, 0xFD, 0xC3, 0xC5}},
    {0x7A, 2, {0x15, 0x27}},
    {0x7B, 2, {0x04, 0x57}},
    {0x7E, 2, {0x01, 0x0E}},
    {0xBF, 1, {0x36}},
    {0xE3, 2, {0x40, 0x40}},
    {0xF0, 1, {0x00}},
    {0xD0, 1, {0x00}},
};

spi_device_handle_t lcd = nullptr;
uint16_t* block[2] = {};

bool command(uint8_t reg, const uint8_t* data = nullptr, size_t length = 0) {
  spi_transaction_ext_t t = {};
  t.base.flags = SPI_TRANS_VARIABLE_CMD | SPI_TRANS_VARIABLE_ADDR;
  t.base.cmd = kOpRegister;
  t.base.addr = uint32_t(reg) << 8;
  t.command_bits = 8;
  t.address_bits = 24;
  if (length > 0 && length <= 4) {
    t.base.flags |= SPI_TRANS_USE_TXDATA;
    memcpy(t.base.tx_data, data, length);
  } else if (length > 0) {
    t.base.tx_buffer = data;
  }
  t.base.length = length * 8;
  return spi_device_polling_transmit(lcd, &t.base) == ESP_OK;
}
}  // namespace

namespace board {
const char* const name = "fnk0104n";
const AudioPins audio = {17, 18, 21, 15, 16, 1};
const int rgb = 40;
const int battery = 8;

bool begin() {
  // Dark until there is a picture
  ledcAttach(kLight, 12000, 8);
  ledcWrite(kLight, 0);
  spi_bus_config_t bus = {};
  bus.data0_io_num = kD0;
  bus.data1_io_num = kD1;
  bus.data2_io_num = kD2;
  bus.data3_io_num = kD3;
  bus.data4_io_num = bus.data5_io_num = bus.data6_io_num = bus.data7_io_num = -1;
  bus.sclk_io_num = kSck;
  bus.max_transfer_sz = BUDDY_WIDTH * kRows * 2;
  bus.flags = SPICOMMON_BUSFLAG_MASTER | SPICOMMON_BUSFLAG_QUAD;
  if (spi_bus_initialize(SPI2_HOST, &bus, SPI_DMA_CH_AUTO) != ESP_OK) return false;
  spi_device_interface_config_t device = {};
  device.clock_speed_hz = kClockHz;
  device.spics_io_num = kCs;
  device.flags = SPI_DEVICE_HALFDUPLEX;
  device.queue_size = 2;
  if (spi_bus_add_device(SPI2_HOST, &device, &lcd) != ESP_OK) return false;

  // The controller has no reset pin of its own: after flashing it can stay black until the board was without power once
  bool ok = command(0x01);
  delay(120);
  for (const Command& c : kInit) ok = command(c.reg, c.data, c.length) && ok;
  ok = command(0x11) && ok;
  delay(120);
  const uint8_t colmod = 0x55, madctl = 0x00;
  ok = command(0x3A, &colmod, 1) && command(0x36, &madctl, 1) && command(0x21) && command(0x29) && ok;

  pinMode(kTouchRst, OUTPUT);
  digitalWrite(kTouchRst, LOW);
  delay(10);
  digitalWrite(kTouchRst, HIGH);
  delay(100);
  Wire.begin(kSda, kScl, 400000);
  for (auto& b : block) b = static_cast<uint16_t*>(heap_caps_malloc(BUDDY_WIDTH * kRows * 2, MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA));
  return ok && block[0] && block[1];
}

uint16_t* allocate() { return static_cast<uint16_t*>(heap_caps_malloc(BUDDY_WIDTH * BUDDY_HEIGHT * 2, MALLOC_CAP_SPIRAM)); }

void show(const uint16_t* pixels) {
  if (!block[0] || !block[1]) return;
  static spi_transaction_ext_t job;
  bool pending = false;
  const auto wait = [&] {
    spi_transaction_t* done;
    if (pending) spi_device_get_trans_result(lcd, &done, portMAX_DELAY);
    pending = false;
  };
  for (int y = 0, k = 0; y < BUDDY_HEIGHT; y += kRows, k ^= 1) {
    // Swap the bytes of the next block while the last one is on its way
    const auto* from = reinterpret_cast<const uint32_t*>(pixels + y * BUDDY_WIDTH);
    auto* to = reinterpret_cast<uint32_t*>(block[k]);
    for (int i = 0; i < BUDDY_WIDTH * kRows / 2; i++) to[i] = (from[i] & 0x00FF00FF) << 8 | (from[i] >> 8 & 0x00FF00FF);
    wait();
    const int x1 = BUDDY_WIDTH - 1, y1 = y + kRows - 1;
    const uint8_t columns[] = {0, 0, uint8_t(x1 >> 8), uint8_t(x1)}, rows[] = {uint8_t(y >> 8), uint8_t(y), uint8_t(y1 >> 8), uint8_t(y1)};
    command(kCaset, columns, 4);
    command(kRaset, rows, 4);
    job = {};
    job.base.flags = SPI_TRANS_MODE_QIO | SPI_TRANS_VARIABLE_CMD | SPI_TRANS_VARIABLE_ADDR;
    job.base.cmd = kOpPixels;
    job.base.addr = uint32_t(kRamwr) << 8;
    job.command_bits = 8;
    job.address_bits = 24;
    job.base.tx_buffer = block[k];
    job.base.length = BUDDY_WIDTH * kRows * 16;
    pending = spi_device_queue_trans(lcd, &job.base, portMAX_DELAY) == ESP_OK;
  }
  wait();
}

void backlight(int percent) { ledcWrite(kLight, uint32_t(percent * 255 / 100)); }

bool touch(int& x, int& y) {
  uint8_t report[4 + kPoints * 7];
  Wire.beginTransmission(kTouch);
  Wire.write(uint8_t(kTouchReport >> 8));
  Wire.write(uint8_t(kTouchReport & 0xFF));
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(kTouch, uint8_t(sizeof report)) != sizeof report) return false;
  for (uint8_t& b : report) b = Wire.read();
  for (int i = 0; i < kPoints; i++) {
    // Bit 7 = valid; 14 bits each, already in pixels
    const uint8_t* p = report + 4 + i * 7;
    if (!(p[0] & 0x80)) continue;
    x = (p[0] & 0x3F) << 8 | p[1];
    y = (p[2] & 0x3F) << 8 | p[3];
    if (x < BUDDY_WIDTH && y < BUDDY_HEIGHT) return true;
  }
  return false;
}

bool i2cWrite(uint8_t address, uint8_t reg, uint8_t value) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}
}  // namespace board
