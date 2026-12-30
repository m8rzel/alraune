#include "crypto.h"

#include <cstring>

namespace buddy {
namespace {
constexpr uint32_t K[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74,
    0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
    0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e,
    0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
    0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};

struct Sha256 {
  uint32_t h[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
  uint8_t block[64];
  size_t used = 0;
  uint64_t total = 0;

  static uint32_t rot(uint32_t v, int n) { return v >> n | v << (32 - n); }
  void compress() {
    uint32_t w[64];
    for (int i = 0; i < 16; i++) w[i] = uint32_t(block[i * 4]) << 24 | uint32_t(block[i * 4 + 1]) << 16 | uint32_t(block[i * 4 + 2]) << 8 | block[i * 4 + 3];
    for (int i = 16; i < 64; i++) {
      const uint32_t a = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >> 3);
      const uint32_t b = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >> 10);
      w[i] = w[i - 16] + a + w[i - 7] + b;
    }
    uint32_t s[8];
    std::memcpy(s, h, sizeof s);
    for (int i = 0; i < 64; i++) {
      const uint32_t t1 = s[7] + (rot(s[4], 6) ^ rot(s[4], 11) ^ rot(s[4], 25)) + ((s[4] & s[5]) ^ (~s[4] & s[6])) + K[i] + w[i];
      const uint32_t t2 = (rot(s[0], 2) ^ rot(s[0], 13) ^ rot(s[0], 22)) + ((s[0] & s[1]) ^ (s[0] & s[2]) ^ (s[1] & s[2]));
      std::memmove(s + 1, s, 7 * sizeof(uint32_t));
      s[4] += t1;
      s[0] = t1 + t2;
    }
    for (int i = 0; i < 8; i++) h[i] += s[i];
  }
  void add(const uint8_t* d, size_t n) {
    total += n;
    while (n) {
      const size_t take = n < 64 - used ? n : 64 - used;
      std::memcpy(block + used, d, take);
      used += take;
      d += take;
      n -= take;
      if (used == 64) {
        compress();
        used = 0;
      }
    }
  }
  void finish(uint8_t out[32]) {
    const uint64_t bits = total * 8;
    const uint8_t one = 0x80, zero = 0;
    add(&one, 1);
    while (used != 56) add(&zero, 1);
    uint8_t len[8];
    for (int i = 0; i < 8; i++) len[i] = uint8_t(bits >> (56 - 8 * i));
    add(len, 8);
    for (int i = 0; i < 32; i++) out[i] = uint8_t(h[i / 4] >> (24 - 8 * (i % 4)));
  }
};
int nibble(char c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1; }
}  // namespace

std::string toHex(const uint8_t* d, size_t n) {
  std::string out;
  out.reserve(n * 2);
  for (size_t i = 0; i < n; i++) {
    out += "0123456789abcdef"[d[i] >> 4];
    out += "0123456789abcdef"[d[i] & 15];
  }
  return out;
}

std::string hmacHex(const std::string& key, const std::string& text) {
  uint8_t k[64] = {};
  if (key.size() > 64) {
    Sha256 s;
    s.add(reinterpret_cast<const uint8_t*>(key.data()), key.size());
    s.finish(k);
  } else {
    std::memcpy(k, key.data(), key.size());
  }
  uint8_t pad[64], digest[32];
  Sha256 inner, outer;
  for (int i = 0; i < 64; i++) pad[i] = k[i] ^ 0x36;
  inner.add(pad, 64);
  inner.add(reinterpret_cast<const uint8_t*>(text.data()), text.size());
  inner.finish(digest);
  for (int i = 0; i < 64; i++) pad[i] = k[i] ^ 0x5c;
  outer.add(pad, 64);
  outer.add(digest, 32);
  outer.finish(digest);
  return toHex(digest, 32);
}

bool isHex(const char* s, size_t n) {
  if (!s || std::strlen(s) != n) return false;
  for (size_t i = 0; i < n; i++)
    if (nibble(s[i]) < 0) return false;
  return true;
}

std::string unhex(const std::string& hex) {
  if (hex.size() % 2 || !isHex(hex.c_str(), hex.size())) return "";
  std::string out;
  for (size_t i = 0; i < hex.size(); i += 2) out += char(nibble(hex[i]) << 4 | nibble(hex[i + 1]));
  return out;
}

std::string base64(const uint8_t* d, size_t n) {
  static const char* A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve((n + 2) / 3 * 4);
  for (size_t i = 0; i < n; i += 3) {
    const uint32_t v = uint32_t(d[i]) << 16 | (i + 1 < n ? uint32_t(d[i + 1]) << 8 : 0) | (i + 2 < n ? d[i + 2] : 0);
    out += A[v >> 18];
    out += A[v >> 12 & 63];
    out += i + 1 < n ? A[v >> 6 & 63] : '=';
    out += i + 2 < n ? A[v & 63] : '=';
  }
  return out;
}

bool same(const std::string& a, const std::string& b) {
  if (a.size() != b.size() || a.empty()) return false;
  uint8_t diff = 0;
  for (size_t i = 0; i < a.size(); i++) diff |= uint8_t(a[i]) ^ uint8_t(b[i]);
  return diff == 0;
}

bool unbase64(const std::string& text, uint8_t* out, size_t n) {
  if (text.size() != (n + 2) / 3 * 4) return false;
  const auto value = [](char c) { return c >= 'A' && c <= 'Z' ? c - 'A' : c >= 'a' && c <= 'z' ? c - 'a' + 26 : c >= '0' && c <= '9' ? c - '0' + 52 : c == '+' ? 62 : c == '/' ? 63 : -1; };
  uint32_t bits = 0;
  int have = 0;
  size_t at = 0;
  for (size_t i = 0; i < text.size() && at < n; i++) {
    const int v = value(text[i]);
    if (v < 0) return false;
    bits = bits << 6 | uint32_t(v);
    have += 6;
    if (have >= 8) {
      have -= 8;
      out[at++] = uint8_t(bits >> have);
    }
  }
  return at == n;
}
}  // namespace buddy
