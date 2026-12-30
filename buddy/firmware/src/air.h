// Wi-Fi and the encrypted connection to the Mac, in a task of its own: joining, searching and the handshake take seconds, and the
// picture must not wait for them. The main loop only exchanges finished pieces with it.
#pragma once
#include <wlan.h>

#include <cstdint>
#include <string>

namespace air {
void begin();
void on(bool on);
void scan();
/** Keeps the network once it worked. */
void join(const std::string& name, const std::string& password);
void forget(const std::string& name);

/** Whom to connect to, if at all. Cheap to call again and again. */
void target(bool wanted, const std::string& identity, const std::string& key, const buddy::MacAddress& address);
/** true = the view changed. */
bool view(buddy::Wifi& out);

/** What came in. A new number means another connection, or none: everything from before is void. */
struct Input {
  uint32_t connection;
  std::string data;
};
Input receive();
/** Only for exactly this connection; for any other the line is dropped. */
void send(const std::string& line, uint32_t connection);
/** Nothing sensible comes over it any more: start over. */
void drop(uint32_t connection);
}  // namespace air
