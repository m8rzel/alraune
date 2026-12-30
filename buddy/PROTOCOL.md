# Protocol of the desk buddy (version 1)

One JSON object per line over the USB serial port of the ESP32-S3 or, without a cable, over TLS (below), UTF-8, at most 6000 characters per line. Longer lines and
anything that is not a known message (boot log, garbage) are ignored. Host: `src/main/buddy/protocol.ts` and `session.ts`.
Device: `buddy/firmware/lib/buddy/session.cpp`. `tests/buddy-firmware.test.ts` runs both against each other.

## Connecting

| Direction | Message | Meaning |
|---|---|---|
| device → host | `{"t":"boot"}` | just started; the host begins again |
| host → device | `{"t":"hello","v":1,"nh":…,"lang":"de"}` | fresh random number `nh`; everything from before is void |
| device → host | `{"t":"hello","v","id","fw","board","paired","nh","nd","p","mic","icons"}` | echoes `nh`, adds its own random number `nd`; `p` proves the pairing key |
| host → device | `{"t":"auth","p":…}` | the host proves the key too; from here on only signed messages |

All proofs are HMAC-SHA256 as hex: `device|nh|nd`, `host|nh|nd` with the pairing key; the session key is the HMAC of `session|nh|nd`.

## Pairing (once, only after a click in the settings)

1. host → `{"t":"pair"}`. The device shows a random code of six digits and sends `{"t":"pair_code","c":HMAC(code, "code|nh|nd")}`:
   a commitment, not the code.
2. The user types the code on the Mac. Only if it matches the commitment (five tries, two minutes) the host sends
   `{"t":"pair_key","k":key,"p":HMAC(code, "key|nh|nd|key")}`. The device accepts one try per code.
3. The device stores the key and answers `{"t":"paired","p":HMAC(key, "paired|nh|nd")}`; the conversation starts over.

`{"t":"pair_stop"}` takes the code off the display. A device that already belongs to a Mac answers `pair` with `{"t":"pair_no"}` (since
firmware 1.2); it can only be paired again after a reset on its display.

## Without a cable (firmware 1.2)

The host listens, the device calls: TCP on a port the host picked once (it only takes another one if that stays
occupied for a minute; the device then learns it over the cable), TLS 1.2 only, cipher suites `ECDHE-PSK-AES256-CBC-SHA` and
`ECDHE-PSK-AES128-CBC-SHA`. Both sides make identity and secret from the pairing key: identity = first 32 hex digits of
HMAC(key, `tls-id`), secret = the 32 bytes of HMAC(key, `tls-psk`). Without the right ones there is no connection, and only private
IPv4 addresses are let in. Inside, the conversation from "Connecting" starts from the beginning, with these differences:

- No pairing. An unpaired device does not answer at all.
- `ping` every 5 s; after 16 s of silence, or after a message that is forged or repeated, the connection is closed and the device calls again.
- The cable wins: while it is connected, the device calls nobody and the host lets nobody in.

Over the proven connection, either way:

- host → `{"t":"net","host":"Mac-Name","port":23456,"ips":["192.168.0.2"]}`: where to call. `host` is the Bonjour name without
  `.local`. Without values the device forgets the address and stops calling.
- host → `{"t":"wifi_scan"}`, `{"t":"wifi_add","n":…,"p":…}` (without `p`: open, or the kept password), `{"t":"wifi_forget","n":…}`. Only
  forgetting works while the setting `wifi` is off. A network is only kept once it worked.
- device → `{"t":"wifi","st":"online","n":…,"q":3,"why":…,"scan":false,"list":[{"n","q","open","kept"}]}` on every change: `st` off, idle, joining
  or online; `q` 1 to 4 bars, 0 = not around; at most 20 networks. `why`: `password`, `missing`, `address`, `failed` for the network, and
  `mac` (name not found), `closed` (refused), `apart` (no answer), `key` (not accepted) for the way to the host. Passwords never come back.

## Signed messages

`{"s":n,"b":"<JSON as text>","m":…}`: `m` is the first half (32 hex digits) of HMAC(session key, `h|n|b`) from the host or `d|n|b`
from the device. `n` rises strictly, so nothing can be repeated, reordered or sent back.

Host → device: `state` (mood, counts, up to 6 short titles), `limits`, `projects`, `icon`, `card`, `nocard`, `voice` (phases listen, think,
confirm, sent, error, idle), `result`, `ping`, `unpair`, and since firmware 1.2 `host`, `event`, `set`, `beep`, `net`, `wifi_scan`, `wifi_add`, `wifi_forget`.
Device → host: `answer` (card + option), `later`, `cards` (show the ones put off again), `icon`, `talk` (project), `audio` (16 kHz mono, 16 bit, base64), `talk_end`, `talk_cancel`,
`talk_send` (text), `pong`, and since firmware 1.2 `settings`, `power`, `wifi`, `forget`.

`limits`: `left` is the percentage still free, `o` the time of the reading if it is older than an hour.

### Settings, tones and battery (firmware 1.2)

The device keeps the settings, over a restart and a new firmware; it is their only source. It sends
`{"t":"settings","vol":40,"mute":false,"tq":true,"td":false,"te":true,"quiet":true,"qf":44,"qt":16,"bright":85,"off":10,"cable":true,"wifi":false,"lang":"mac"}`
after connecting and after every change, always complete. The host changes some of them with `{"t":"set","vol":20}` and gets `settings`
as the answer. All changes go through the device one after the other, so the last one counts. Values out of range are ignored on both sides.

| Key | Meaning |
|---|---|
| `vol`, `mute` | volume 0 to 100, muted |
| `tq`, `td`, `te` | tone for a new question, a finished and a failed thread |
| `quiet`, `qf`, `qt` | quiet hours, from and to in half hours since midnight |
| `bright`, `off`, `cable` | brightness 10 to 100, minutes until the display goes dark (1, 2, 5, 10, 30, 0 = never), stays on with the cable |
| `wifi` | Wi-Fi on |
| `lang` | `mac` (as the app), `de`, `en` |

- `{"t":"event","e":"question"}` (`done`, `fail`): something a tone may announce. The host sends it once per question, never for one older
  than a minute and never while the Mac is locked. The device decides whether it makes a sound: switched on, no quiet hours, nobody
  speaking, 10 s since the last tone (1.5 s if a question follows something else). `{"t":"beep"}` plays the test tone.
- `{"t":"power","usb":true,"bat":true,"mv":4120,"pct":72}`: `usb` = cable to a computer; `bat` is missing if nothing was measured; `pct`
  only without the cable.
- `{"t":"host","n":…}`: name of the Mac, for the settings on the display; only kept while connected.
- `{"t":"forget"}`: the device was reset and gives up its key; the host deletes the pairing. If the message does not arrive, the hello
  of the known device says `paired: false`. That is unproven, so the host only says so and deletes nothing.

### Project icons

A device that sends `icons` in its hello (edge length in pixels, 16 to 44) gets `c`, `f` (colours of the initials) and `i` (name of the
finished icon) with each entry of `projects`. The name is made from the content: same name, same picture, so the device keeps icons
across reconnects (in memory only) and asks for the missing ones with `{"t":"icon","i":…}`, one at a time and only while no question
is open and nobody speaks or touches the display. The answer is `{"t":"icon","i":…,"d":…}`: RGB565, little-endian, base64; without `d`
there is none. Only names from the current list are answered, at most three times per connection.

Both directions stay compatible without a new protocol version: firmware before 1.1 sends no `icons` and gets the list as before; an
app before that sends no `i`, and the display shows initials. Unknown signed messages have no effect on either side: an app before the
settings does not show them, firmware before 1.2 makes no sound.

Cards, options, projects and texts are named by random one-time handles that only apply to this connection. Internal IDs and
chat contents never go to the device; what looks like a key or a file path is cut out of titles and questions (`text.ts`). Without a valid message for 40 s (16 s without a cable) both sides consider the connection gone,
and the device clears everything it shows.

A change that an older device does not understand gets a new version number; the host then says so instead of guessing.
