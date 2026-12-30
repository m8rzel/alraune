# Desk buddy

A small display on the USB cable: shows which threads run, wait or are done, lights up when a question is open, answers ordinary
cards by touch, shows how much of the limits of Claude Code and Codex is left and takes spoken tasks for the project you pick by its icon. No Wi-Fi, no Bluetooth.

| Board | Build target | State |
|---|---|---|
| Freenove FNK0104N, 3.5", 320×480 (ST77922, ST7123, ES8311) | `fnk0104n` | runs on the device |
| Freenove FNK0104B, 2.8", 240×320 (ILI9341, FT6336, ES8311) | `fnk0104b` | builds, not yet tried on a device |

Both: ESP32-S3, 16 MB flash, 8 MB PSRAM. Where pins and start-up sequences come from is written at the top of
`firmware/src/board_*.cpp`. [PROTOCOL.md](PROTOCOL.md) describes the messages.

## Build

Needs [PlatformIO](https://platformio.org) (`brew install platformio`); it puts compilers and libraries into `~/.platformio` and
`buddy/firmware/.pio`.

    cd buddy/firmware
    pio run -e fnk0104n

The fonts are generated: `uv run buddy/tools/make_fonts.py`, only after changing sizes or characters.

## Put it onto the board

`tools/flash.py` checks chip, flash size, PSRAM and MAC before every write and refuses without a complete backup that was read twice
with the same result. It writes only the flash, no eFuses. `pio run -t upload` is switched off on purpose.

1. Switch the buddy off in the app (Settings → Devices), otherwise the port is in use.
2. `ls /dev/cu.usbmodem*` shows the port. Nothing there: probably a cable that only charges.
3. Back up what is on the board, outside the repo (it can contain Wi-Fi passwords and keys):

        PY=$(brew --prefix platformio)/libexec/bin/python
        DIR="$HOME/Library/Application Support/Alraune-Buddy-Sicherung"
        $PY ~/.platformio/packages/tool-esptoolpy/esptool.py --port /dev/cu.usbmodem101 read_mac
        $PY buddy/tools/flash.py backup --port /dev/cu.usbmodem101 --mac <MAC> --dir "$DIR"

4. `$PY buddy/tools/flash.py write --port /dev/cu.usbmodem101 --mac <MAC> --dir "$DIR" --board fnk0104n`
5. The display stays black: unplug the board once (its controller only resets when the power goes).

Back to the old firmware, after checking the MAC again:

    $PY ~/.platformio/packages/tool-esptoolpy/esptool.py --chip esp32s3 --port /dev/cu.usbmodem101 --baud 921600 write_flash \
      --flash_mode keep --flash_freq keep --flash_size keep 0x0 "$DIR/<backup>.bin"

## Pair

Settings → Devices → Desk buddy: switch on, "Pair", type in the six digits from the display. From then on it connects by itself.

## Settings on the display

The gear at the top right of the start page (also without a connection): sound, display, device. The app shows the same under Settings →
Devices while the buddy is connected.

- **Tones:** new question and failed thread are on, finished thread is off, quiet hours from 22:00 to 08:00, volume 40 %. The board has only
  a socket for a speaker and cannot tell whether one is plugged in: if the test tone is not to be heard, that is the first thing to check.
- **Display:** dimmed after two minutes, dark after ten; stays on (dimmed) while the cable to the Mac is in. A question or a touch wakes
  it, the first touch does nothing else.
- **Battery:** the voltage is measured (GPIO 8 on the 3.5" board, GPIO 9 on the 2.8"), the percentage is estimated from it and smoothed.
  With the cable in there is only the voltage, because the charger lifts it. The boards do not tell the processor whether they are
  charging, so the display does not claim it. A plain charger looks like no cable.
- **Language:** as the app, or fixed. Texts that come from the Mac (answers, times of the limits) stay in the language of the app.
- **Reset** deletes the pairing and all settings; "Remove buddy" in the app only the pairing.

## Without a device

    cd buddy/firmware && pio run -e sim && cd ../..
    node buddy/sim/viewer.mjs --demo                 # http://127.0.0.1:4790, made-up content (--small: the 2.8" display)
    node buddy/sim/pictures.mjs /tmp/buddy.png limits,talk,sound   # pictures without a window (--small as well)
    node buddy/sim/viewer.mjs --socket /tmp/buddy    # for a test instance of the app:
    LEITSTAND_TEST=1 LEITSTAND_DATA_DIR=/tmp/x LEITSTAND_BUDDY_SOCKET=/tmp/buddy npx electron .

`scripts/check-buddy.cjs` runs the whole way once: pair, answer, speak. The target `fnk0104n-diag` is for checking a board only:
`#diag` reports frame rate and touches, `#mic` sends 4 s of sound.

## What the device may do

- Off by default; without the switch no port is opened, and once paired only the port of the paired device.
- Approvals: only plain development commands from a fixed list (`PLAIN_COMMANDS` in `src/main/buddy/cards.ts`), only once. Pushes,
  sudo, keys, payments, lasting permissions, websites, files, connectors and everything unknown is only shown: "confirm on the Mac".
- Questions: only if text and options can be read on the display unchanged and to the end and mention nothing sensitive. "Later"
  puts a card off; tapping "needs you" on the start page or in the list brings it back.
- An answer counts for exactly the card that was shown, while a run is waiting for it. With the Mac locked the display is empty and
  input is refused.
- Spoken tasks go to the coordinator as an ordinary message after the text was confirmed on the display. In such a turn it can neither
  apply nor discard work.

## Known limits

- Whoever sits at the paired device can use it; it has no lock of its own besides the one of the Mac.
- The pairing key goes over the USB cable once and lies readable in the flash of the device (no flash encryption, because that would
  set eFuses). Programs that already run under your user account could read along; it protects against foreign devices, not against those.
- File paths and keys are recognized by their form and cut out of titles and questions. A folder name after a space at the end of a
  path, a path of only two folders (`src/main`), or a password without any label, can slip through.
- The list of sensitive words for questions is a net, not proof: an agent can phrase a question so that it seems harmless. Real
  permissions are therefore decided by the list of commands, not by words.
