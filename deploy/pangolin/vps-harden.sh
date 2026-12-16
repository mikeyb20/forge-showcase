#!/usr/bin/env bash
# Harden the Pangolin VPS (deploy/pangolin/README.md, step 1). Ubuntu 22.04/24.04 or Debian 12.
# Run as root ON THE VPS, from an SSH session that already goes over Tailscale:
#   sudo bash vps-harden.sh          apply (safe to run again)
#   sudo bash vps-harden.sh check    print the state, change nothing
#
# What it does:
#   1. SSH: keys only, no passwords, no keyboard-interactive, root only with a key.
#   2. Firewall (ufw): SSH only over tailscale0; 80/tcp, 443/tcp and 51820/udp open for
#      Pangolin; everything else in is dropped. Docker-published ports skip ufw, so the
#      Pangolin compose file is what really decides 80/443/51820 (README step 2 removes
#      21820/udp there).
#   3. Automatic security updates (unattended-upgrades), reboot at 04:30 when one needs it.
# It refuses to run (and changes nothing) unless Tailscale is up and an SSH key is installed,
# so it can't lock you out.
set -euo pipefail

MODE=${1:-apply}
SSHD_DROPIN=/etc/ssh/sshd_config.d/10-forge-hardening.conf
UU_DROPIN=/etc/apt/apt.conf.d/52forge-unattended

say() { printf '%s\n' "$*"; }
die() { printf 'vps-harden: %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "run as root (sudo bash $0)"

ts_ip() { tailscale ip -4 2>/dev/null | head -n1 || true; }

check() {
    say "Tailscale IPv4:      $(ts_ip || true)"
    say "SSH password login:  $(sshd -T 2>/dev/null | awk '/^passwordauthentication/{print $2}')"
    say "SSH root login:      $(sshd -T 2>/dev/null | awk '/^permitrootlogin/{print $2}')"
    say "Firewall:"
    ufw status verbose 2>/dev/null | sed 's/^/  /' || say "  ufw not installed"
    say "Unattended upgrades: $(systemctl is-enabled unattended-upgrades 2>/dev/null || echo missing)"
    say "Listening sockets:"
    ss -tulpn | sed 's/^/  /'
}

if [[ $MODE == check ]]; then check; exit 0; fi
[[ $MODE == apply ]] || die "unknown mode '$MODE' (apply or check)"

# ── Lock-out guards ────────────────────────────────────────────
command -v tailscale >/dev/null || die "Tailscale is not installed (README step 1 installs it first)"
TS_IP=$(ts_ip)
[[ -n $TS_IP ]] || die "Tailscale is not up (run: tailscale up)"
keys=0
for f in /root/.ssh/authorized_keys /home/*/.ssh/authorized_keys; do
    [[ -s $f ]] && keys=1
done
[[ $keys -eq 1 ]] || die "no SSH key in any authorized_keys; add yours before turning passwords off"
client_ip=${SSH_CONNECTION:-}
client_ip=${client_ip%% *}
if [[ -n $client_ip && $client_ip != 100.* && $client_ip != fd7a:115c:a1e0:* ]]; then
    die "this SSH session comes from $client_ip, not over Tailscale. Reconnect with: ssh root@$TS_IP"
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ufw unattended-upgrades

# ── 1. SSH ─────────────────────────────────────────────────────
cat > "$SSHD_DROPIN" <<'CONF'
# deploy/pangolin/vps-harden.sh
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
PermitEmptyPasswords no
X11Forwarding no
MaxAuthTries 3
CONF
sshd -t || { rm -f "$SSHD_DROPIN"; die "sshd rejected the settings; removed them, nothing else changed"; }
systemctl reload ssh 2>/dev/null || systemctl reload sshd

# ── 2. Firewall ────────────────────────────────────────────────
ufw --force reset >/dev/null
ufw default deny incoming
ufw default allow outgoing
ufw allow in on tailscale0 comment 'tailnet (SSH and admin)'
ufw allow 80/tcp comment 'Pangolin: ACME + redirect'
ufw allow 443/tcp comment 'Pangolin: HTTPS'
ufw allow 51820/udp comment 'Pangolin: Newt tunnel'
# Tailscale's own UDP port, so peers can connect directly instead of through DERP.
ufw allow 41641/udp comment 'Tailscale direct'
ufw --force enable

# ── 3. Automatic security updates ──────────────────────────────
cat > "$UU_DROPIN" <<'CONF'
// deploy/pangolin/vps-harden.sh
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
CONF
systemctl enable --now unattended-upgrades >/dev/null

say "Done. SSH now only answers on tailscale0 ($TS_IP)."
check
