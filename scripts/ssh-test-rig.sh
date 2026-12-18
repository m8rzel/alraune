#!/bin/sh
# Wegwerf-sshd im Docker für tests/ssh-live-container.test.ts – mit eigenem Test-Schlüssel und eigener ssh-Konfiguration,
# nie ~/.ssh oder Schlüssel des Nutzers. Lauscht nur auf 127.0.0.1:2222.
#   sh scripts/ssh-test-rig.sh <ordner>      (z. B. ein Scratch-Ordner; wird angelegt)
#   LEITSTAND_LIVE_SSH_RIG=<ordner> npm test -- tests/ssh-live-container.test.ts
#   docker rm -f alraune-ssh-test             (danach aufräumen)
# Braucht ein lokal vorhandenes Alpine-basiertes Image (Standard redis:7-alpine) und Netz für „apk add openssh“ im Container.
set -eu
DIR=${1:?Ordner angeben}
IMAGE=${RIG_IMAGE:-redis:7-alpine}
mkdir -p "$DIR"
DIR=$(cd "$DIR" && pwd)
rm -f "$DIR/key" "$DIR/key.pub" "$DIR/known_hosts"
ssh-keygen -q -t ed25519 -N '' -C alraune-test -f "$DIR/key"
PUB=$(cat "$DIR/key.pub")
docker rm -f alraune-ssh-test >/dev/null 2>&1 || true
docker run -d --name alraune-ssh-test -p 127.0.0.1:2222:22 "$IMAGE" sh -c "apk add --no-cache openssh >/dev/null && ssh-keygen -A && adduser -D -s /bin/sh tester && passwd -u tester >/dev/null 2>&1; mkdir -p /home/tester/.ssh && echo '$PUB' > /home/tester/.ssh/authorized_keys && chown -R tester /home/tester/.ssh && chmod 700 /home/tester/.ssh && chmod 600 /home/tester/.ssh/authorized_keys && exec /usr/sbin/sshd -D -e" >/dev/null
cat > "$DIR/config" <<CFG
Host alraune-test
  HostName 127.0.0.1
  Port 2222
  User tester
  IdentityFile $DIR/key
  IdentitiesOnly yes
  IdentityAgent none
  UserKnownHostsFile $DIR/known_hosts
  StrictHostKeyChecking accept-new
CFG
printf '#!/bin/sh\nexec /usr/bin/ssh -F %s/config "$@"\n' "$DIR" > "$DIR/ssh"
chmod +x "$DIR/ssh"
for i in $(seq 1 30); do
  if "$DIR/ssh" -o BatchMode=yes alraune-test true 2>/dev/null; then echo "Bereit: LEITSTAND_LIVE_SSH_RIG=$DIR"; exit 0; fi
  sleep 1
done
echo "sshd antwortet nicht" >&2
exit 1
