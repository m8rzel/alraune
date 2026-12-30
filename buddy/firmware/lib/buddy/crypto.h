// SHA-256, HMAC, hex and base64 without a library, so that board and simulator run the same code.
#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
namespace buddy {
/** HMAC-SHA256 as lowercase hex. The key is raw bytes. */
std::string hmacHex(const std::string& key, const std::string& text);
/** Bytes behind a hex text; empty if it is not valid hex. */
std::string unhex(const std::string& hex);
std::string toHex(const uint8_t* data, size_t n);
bool isHex(const char* s, size_t n);
std::string base64(const uint8_t* data, size_t n);
/** Bytes behind a base64 text of exactly n bytes; false if it is anything else. */
bool unbase64(const std::string& text, uint8_t* out, size_t n);
/** Comparison whose duration says nothing about where the texts differ. */
bool same(const std::string& a, const std::string& b);
}  // namespace buddy
