# Protocol of the desk buddy (version 1)

One JSON object per line over the USB serial port of the ESP32-S3, UTF-8, at most 6000 characters per line. Longer lines and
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

`{"t":"pair_stop"}` takes the code off the display.

## Signed messages

`{"s":n,"b":"<JSON as text>","m":…}`: `m` is the first half (32 hex digits) of HMAC(session key, `h|n|b`) from the host or `d|n|b`
from the device. `n` rises strictly, so nothing can be repeated, reordered or sent back.

Host → device: `state` (mood, counts, up to 6 short titles), `limits`, `projects`, `icon`, `card`, `nocard`, `voice` (phases listen, think,
confirm, sent, error, idle), `result`, `ping`, `unpair`.
Device → host: `answer` (card + option), `later`, `cards` (show the ones put off again), `icon`, `talk` (project), `audio` (16 kHz mono, 16 bit, base64), `talk_end`, `talk_cancel`,
`talk_send` (text), `pong`.

`limits`: `left` is the percentage still free, `o` the time of the reading if it is older than an hour.

### Project icons

A device that sends `icons` in its hello (edge length in pixels, 16 to 44) gets `c`, `f` (colours of the initials) and `i` (name of the
finished icon) with each entry of `projects`. The name is made from the content: same name, same picture, so the device keeps icons
across reconnects (in memory only) and asks for the missing ones with `{"t":"icon","i":…}`, one at a time and only while no question
is open and nobody speaks or touches the display. The answer is `{"t":"icon","i":…,"d":…}`: RGB565, little-endian, base64; without `d`
there is none. Only names from the current list are answered, at most three times per connection.

Both directions stay compatible without a new protocol version: firmware before 1.1 sends no `icons` and gets the list as before; an
app before that sends no `i`, and the display shows initials.

Cards, options, projects and texts are named by random one-time handles that only apply to this connection. Internal IDs and
chat contents never go to the device; what looks like a key or a file path is cut out of titles and questions (`text.ts`). Without a valid message for 40 s both sides consider the connection gone,
and the device clears everything it shows.

A change that an older device does not understand gets a new version number; the host then says so instead of guessing.
