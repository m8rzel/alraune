"""Puts the buddy firmware onto one particular board (buddy/README.md).
Refuses if the chip, the flash size or the MAC differ, or if there is no complete backup of this very board.

  python flash.py backup --port /dev/cu.usbmodem101 --mac a0:b1:c2:d3:e4:f5 --dir <folder outside the repo>
  python flash.py write  --port /dev/cu.usbmodem101 --mac a0:b1:c2:d3:e4:f5 --dir <the same folder> --board fnk0104n

Only writes the flash: no eFuses, no secure boot. Run it with the Python of PlatformIO, which has what esptool needs."""
import argparse, glob, hashlib, os, re, subprocess, sys, time

SIZE = 16 * 1024 * 1024
HOME = os.path.expanduser('~/.platformio/packages')
ESPTOOL = os.path.join(HOME, 'tool-esptoolpy', 'esptool.py')
BOOT_APP = os.path.join(HOME, 'framework-arduinoespressif32', 'tools', 'partitions', 'boot_app0.bin')
FIRMWARE = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'firmware', '.pio', 'build'))

def stop(text):
    sys.exit('Stopped, nothing written: ' + text)

def esptool(port, *args, after='no_reset', quiet=False):
    cmd = [sys.executable, ESPTOOL, '--chip', 'esp32s3', '--port', port, '--baud', '921600', '--after', after, *args]
    r = subprocess.run(cmd, stdout=subprocess.PIPE if quiet else None, stderr=subprocess.STDOUT if quiet else None, text=True)
    if r.returncode: stop((r.stdout or '')[-600:] or 'esptool failed')
    return r.stdout or ''

def check(port, mac):
    if not re.fullmatch(r'/dev/cu\.usbmodem[\w.-]+', port): stop('not a USB port of an ESP32-S3: ' + port)
    out = esptool(port, 'flash_id', quiet=True)
    found = re.search(r'^MAC: ([0-9a-f:]{17})', out, re.M)
    if 'Chip is ESP32-S3' not in out: stop('not an ESP32-S3')
    if 'Detected flash size: 16MB' not in out: stop('not 16 MB of flash')
    if 'PSRAM 8MB' not in out: stop('not 8 MB of PSRAM')
    if not found or found[1] != mac.lower(): stop(f'another device: {found and found[1]}')
    print('Device checked: ESP32-S3, 16 MB flash, 8 MB PSRAM, MAC', found[1])

def digest(path):
    with open(path, 'rb') as f: return hashlib.file_digest(f, 'sha256').hexdigest()

def backups(folder, mac):
    files = sorted(glob.glob(os.path.join(glob.escape(folder), f"flash-{mac.replace(':', '').lower()}-*.bin")))
    return [f for f in files if os.path.getsize(f) == SIZE]

p = argparse.ArgumentParser()
p.add_argument('what', choices=['backup', 'write'])
p.add_argument('--port', required=True)
p.add_argument('--mac', required=True)
p.add_argument('--dir', required=True)
p.add_argument('--board', choices=['fnk0104n', 'fnk0104n-diag', 'fnk0104b'])
a = p.parse_args()

if a.what == 'backup':
    check(a.port, a.mac)
    os.umask(0o077)
    os.makedirs(a.dir, exist_ok=True)
    base = os.path.join(a.dir, f"flash-{a.mac.replace(':', '').lower()}-{time.strftime('%Y-%m-%d-%H%M%S')}")
    for n in (1, 2): esptool(a.port, 'read_flash', '0', hex(SIZE), f'{base}-{n}.bin', after='no_reset' if n == 1 else 'hard_reset')
    if digest(f'{base}-1.bin') != digest(f'{base}-2.bin'): stop('the two readings differ, please repeat')
    print('Backup complete, read twice, identical:', digest(f'{base}-1.bin'))
else:
    if not a.board: stop('--board is missing')
    # Two identical readings of this board
    sums = [digest(f) for f in backups(a.dir, a.mac)]
    if not any(sums.count(s) > 1 for s in sums): stop('no backup of this board that was read twice with the same result')
    build = os.path.join(FIRMWARE, a.board)
    parts = [('0x0', os.path.join(build, 'bootloader.bin')), ('0x8000', os.path.join(build, 'partitions.bin')), ('0xe000', BOOT_APP), ('0x10000', os.path.join(build, 'firmware.bin'))]
    for _, f in parts:
        if not os.path.isfile(f): stop('missing, please build first: ' + f)
    check(a.port, a.mac)
    images = [x for part in parts for x in part]
    esptool(a.port, 'write_flash', '--flash_mode', 'keep', '--flash_freq', 'keep', '--flash_size', 'keep', *images)
    esptool(a.port, 'verify_flash', '--flash_mode', 'keep', '--flash_freq', 'keep', '--flash_size', 'keep', *images, after='hard_reset')
    print('Written and verified. If the display stays black: unplug the board once.')
