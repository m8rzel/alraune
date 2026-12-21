#!/bin/sh
# Throwaway sshd in Docker for tests/ssh-live-container.test.ts – with its own test key and its own ssh config,
# never ~/.ssh or the user's keys. Listens on 127.0.0.1:2222 only.
#   sh scripts/ssh-test-rig.sh <folder>      (e.g. a scratch folder; created if missing)
#   LEITSTAND_LIVE_SSH_RIG=<folder> npm test -- tests/ssh-live-container.test.ts
#   docker rm -f alraune-ssh-test             (clean up afterwards)
# Needs a locally available Alpine-based image (default redis:7-alpine) and network access for "apk add openssh" in the container.
set -eu
DIR=${1:?specify a folder}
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
  if "$DIR/ssh" -o BatchMode=yes alraune-test true 2>/dev/null; then echo "Ready: LEITSTAND_LIVE_SSH_RIG=$DIR"; exit 0; fi
  sleep 1
done
echo "sshd is not responding" >&2
exit 1
