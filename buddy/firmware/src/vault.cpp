#include "vault.h"

#include <esp_efuse.h>
#include <esp_efuse_table.h>
#include <esp_mac.h>
#include <esp_random.h>
#include <mbedtls/gcm.h>
#include <mbedtls/platform_util.h>
#include <mbedtls/sha256.h>

#include <vector>

namespace vault {
namespace {
constexpr size_t kNonce = 12, kTag = 16;

bool secret(Preferences& store, uint8_t out[32]) {
  uint8_t in[16 + 6 + 16] = {};
  if (esp_efuse_read_field_blob(ESP_EFUSE_OPTIONAL_UNIQUE_ID, in, 128) != ESP_OK || esp_efuse_mac_get_default(in + 16) != ESP_OK) return false;
  if (store.getBytesLength("salt") != 16) {
    uint8_t salt[16];
    esp_fill_random(salt, sizeof salt);
    if (store.putBytes("salt", salt, sizeof salt) != sizeof salt) return false;
  }
  if (store.getBytes("salt", in + 22, 16) != 16) return false;
  const bool ok = mbedtls_sha256(in, sizeof in, out, 0) == 0;
  mbedtls_platform_zeroize(in, sizeof in);
  return ok;
}

/** in and out may not overlap; the name of the entry is bound to its content. */
bool crypt(Preferences& store, const char* name, int mode, const uint8_t* nonce, uint8_t* tag, const uint8_t* in, uint8_t* out, size_t n) {
  uint8_t key[32];
  if (!secret(store, key)) return false;
  mbedtls_gcm_context c;
  mbedtls_gcm_init(&c);
  const auto* aad = reinterpret_cast<const uint8_t*>(name);
  bool ok = mbedtls_gcm_setkey(&c, MBEDTLS_CIPHER_ID_AES, key, 256) == 0;
  if (ok && mode == MBEDTLS_GCM_ENCRYPT) ok = mbedtls_gcm_crypt_and_tag(&c, mode, n, nonce, kNonce, aad, strlen(name), in, out, kTag, tag) == 0;
  else if (ok) ok = mbedtls_gcm_auth_decrypt(&c, n, nonce, kNonce, aad, strlen(name), tag, kTag, in, out) == 0;
  mbedtls_gcm_free(&c);
  mbedtls_platform_zeroize(key, sizeof key);
  return ok;
}
}  // namespace

bool put(Preferences& store, const char* name, const std::string& text) {
  if (text.empty()) return store.remove(name) || !store.isKey(name);
  std::vector<uint8_t> all(kNonce + kTag + text.size());
  esp_fill_random(all.data(), kNonce);
  if (!crypt(store, name, MBEDTLS_GCM_ENCRYPT, all.data(), all.data() + kNonce, reinterpret_cast<const uint8_t*>(text.data()), all.data() + kNonce + kTag, text.size())) return false;
  return store.putBytes(name, all.data(), all.size()) == all.size();
}

std::string get(Preferences& store, const char* name) {
  const size_t n = store.isKey(name) ? store.getBytesLength(name) : 0;
  if (n <= kNonce + kTag) return "";
  std::vector<uint8_t> all(n);
  store.getBytes(name, all.data(), n);
  std::string text(n - kNonce - kTag, '\0');
  if (!crypt(store, name, MBEDTLS_GCM_DECRYPT, all.data(), all.data() + kNonce, all.data() + kNonce + kTag, reinterpret_cast<uint8_t*>(&text[0]), text.size())) return "";
  return text;
}
}  // namespace vault
