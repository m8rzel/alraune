// Keeps secrets in the flash encrypted (AES-256-GCM). The key is made from the ID the maker burned into the chip and a random salt
// next to the data: that helps against a look at a copy of the flash, not against someone who has the device itself. More would
// need flash encryption, which sets eFuses for good (buddy/README.md, "Known limits").
#pragma once
#include <Preferences.h>

#include <string>

namespace vault {
/** Empty text removes the entry. false = not stored. */
bool put(Preferences& store, const char* name, const std::string& text);
/** Empty = nothing there, or made on another chip. */
std::string get(Preferences& store, const char* name);
}  // namespace vault
