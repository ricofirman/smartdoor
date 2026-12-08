"""Generate a local Mosquitto configuration, then run the installed broker."""
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import threading

DISCOVERY_PORT = 1884

root = Path(__file__).parent
config = dict(line.split("=", 1) for line in (root / ".env").read_text().splitlines()
              if "=" in line and not line.startswith("#"))
binary = shutil.which("mosquitto") or str(Path(os.environ.get("PROGRAMFILES", "C:/Program Files")) / "mosquitto/mosquitto.exe")
if not Path(binary).is_file():
    sys.exit("Mosquitto belum terpasang. Unduh installer Windows: https://mosquitto.org/download/ lalu jalankan lagi.")
passwd = Path(binary).with_name("mosquitto_passwd.exe")
if not passwd.is_file():
    sys.exit("mosquitto_passwd.exe tidak ditemukan. Pasang Mosquitto beserta utility-nya.")


def fix_windows_acl(path: Path) -> None:
    if os.name != "nt" or not path.exists():
        return
    user = os.environ.get("USERNAME", "")
    domain = os.environ.get("USERDOMAIN", "")
    principal = f"{domain}\\{user}" if domain and user else user
    if principal:
        subprocess.run(
            ["icacls", str(path), "/inheritance:r", "/grant:r", f"{principal}:(F)"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False,
        )


def local_ipv4s() -> list[str]:
    ips: set[str] = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith(("127.", "169.254.")):
                ips.add(ip)
    except OSError:
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("8.8.8.8", 80))
            ip = probe.getsockname()[0]
            if not ip.startswith(("127.", "169.254.")):
                ips.add(ip)
    except OSError:
        pass
    return sorted(ips)


def beacon_loop(prefix: str, mqtt_port: int, stop: threading.Event) -> None:
    payload = f"SMARTDOOR_BROKER|{prefix}|{mqtt_port}".encode("utf-8")
    while not stop.is_set():
        for ip in local_ipv4s():
            parts = ip.split(".")
            targets = [("255.255.255.255", DISCOVERY_PORT)]
            if len(parts) == 4:
                targets.append((f"{parts[0]}.{parts[1]}.{parts[2]}.255", DISCOVERY_PORT))
            try:
                with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
                    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
                    sock.bind((ip, 0))
                    for target in targets:
                        try:
                            sock.sendto(payload, target)
                        except OSError:
                            pass
            except OSError:
                pass
        stop.wait(2.0)


port = int(config["MQTT_PORT"])
with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
    probe.settimeout(0.5)
    if probe.connect_ex(("127.0.0.1", port)) == 0:
        sys.exit(
            f"Port {port} sedang dipakai (biasanya service Mosquitto bawaan Windows aktif otomatis setelah instal).\n"
            "Hentikan dulu lewat PowerShell Run as Administrator:\n"
            "  Stop-Service mosquitto\n"
            "  Set-Service mosquitto -StartupType Manual\n"
            "Lalu jalankan lagi: python .\\start_broker.py"
        )

password_file = root / "mosquitto.passwd"
fix_windows_acl(password_file)
subprocess.run([str(passwd), "-b", "-c", str(password_file), config["MQTT_USERNAME"], config["MQTT_PASSWORD"]], check=True)
fix_windows_acl(password_file)
acl = root / "mosquitto.acl"
acl.write_text(f'user {config["MQTT_USERNAME"]}\ntopic readwrite {config["MQTT_PREFIX"]}/#\n')
broker_config = root / "mosquitto.conf"
broker_config.write_text(
    f'listener {config["MQTT_PORT"]} 0.0.0.0\nallow_anonymous false\n'
    f'password_file {password_file.as_posix()}\nacl_file {acl.as_posix()}\n'
    'persistence false\nconnection_messages true\nlog_dest stdout\n', encoding="utf-8")

stop_beacon = threading.Event()
beacon_thread = threading.Thread(
    target=beacon_loop, args=(config["MQTT_PREFIX"], port, stop_beacon), daemon=True
)
beacon_thread.start()

ips = ", ".join(local_ipv4s()) or "127.0.0.1"
print(f"Broker MQTT lokal berjalan (IP: {ips} | Auto-discover UDP:{DISCOVERY_PORT}). Ctrl+C untuk berhenti.", flush=True)
try:
    subprocess.run([binary, "-c", str(broker_config), "-v"], check=True)
except KeyboardInterrupt:
    pass
finally:
    stop_beacon.set()
