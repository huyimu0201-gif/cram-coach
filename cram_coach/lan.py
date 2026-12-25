"""Local pairing. Only a loopback client can see the single-use PIN."""

from http.cookies import SimpleCookie, CookieError
from ipaddress import IPv4Address, IPv4Network
import secrets
import socket
import sys
from threading import Lock
from time import monotonic


def addresses():
    ips = set()
    try:
        ips.update(
            r[4][0]
            for r in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
        )
    except OSError:
        pass
    if sys.platform != "win32":
        import fcntl
        import struct

        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            for _, name in socket.if_nameindex():
                try:
                    data = fcntl.ioctl(
                        sock, 0x8915, struct.pack("256s", name.encode()[:15])
                    )
                    ips.add(socket.inet_ntoa(data[20:24]))
                except OSError:
                    pass
    networks = [
        IPv4Network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
    ]
    return sorted(ip for ip in ips if any(IPv4Address(ip) in n for n in networks))


class Pairing:
    def __init__(self):
        self.ips = addresses()
        self.lock = Lock()
        self.token = None
        self.pin = f"{secrets.randbelow(1000000):06}"
        self.expires = monotonic() + 600
        self.tries = 5

    def info(self, scheme, port):
        urls = [f"{scheme}://{ip}:{port}/" for ip in self.ips]
        return dict(
            urls=urls,
            qr_svg=qr_svg(urls[0]) if urls else "",
            pin=self.pin if monotonic() < self.expires else None,
        )

    def pair(self, pin):
        with self.lock:
            if not self.pin or monotonic() >= self.expires:
                return None
            self.tries -= 1
            if isinstance(pin, str) and secrets.compare_digest(
                pin.encode(), self.pin.encode()
            ):
                self.pin = None
                self.token = secrets.token_urlsafe(32)
                return self.token
            if not self.tries:
                self.pin = None

    def authenticated(self, header):
        try:
            cookie = SimpleCookie(header).get("cram_mobile")
            return bool(
                self.token
                and cookie
                and secrets.compare_digest(self.token.encode(), cookie.value.encode())
            )
        except CookieError:
            return False


def qr_svg(url):
    """Fixed QR version 2-L, byte mode, mask 0 for a numeric LAN origin."""
    raw = url.encode("ascii")
    if len(raw) > 32:
        raise ValueError("URL too long")
    bits = "0100" + f"{len(raw):08b}" + "".join(f"{b:08b}" for b in raw) + "0000"
    data = [int(bits[i : i + 8], 2) for i in range(0, len(bits), 8)]
    data.extend(([236, 17] * 17)[: 34 - len(data)])

    # QR Reed-Solomon parity over GF(256), ten check symbols.
    def mul(a, b):
        p = 0
        while b:
            if b & 1:
                p ^= a
            a = (a << 1) ^ (0x11D if a & 128 else 0)
            b >>= 1
        return p

    parity = [0] * 10
    for b in data:
        factor = b ^ parity[0]
        parity = [
            v ^ mul(factor, c)
            for v, c in zip(
                parity[1:] + [0], [216, 194, 159, 111, 199, 94, 95, 113, 157, 193]
            )
        ]
    stream = iter("".join(f"{b:08b}" for b in data + parity))
    grid = [[None] * 25 for _ in range(25)]
    for x, y in [(3, 3), (21, 3), (3, 21), (18, 18)]:
        alignment = x == y == 18
        radius = 2 if alignment else 4
        for j in range(max(0, y - radius), min(25, y + radius + 1)):
            for i in range(max(0, x - radius), min(25, x + radius + 1)):
                d = max(abs(i - x), abs(j - y))
                grid[j][i] = d != 1 if alignment else d in (0, 1, 3)
    for i in range(8, 17):
        grid[i][6] = grid[6][i] = i % 2 == 0
    for i in range(15):
        bit = (0x77C4 >> i) & 1
        if i < 8:
            grid[i + (i >= 6)][8] = grid[8][24 - i] = bit
        else:
            grid[8][14 - i + (i == 8)] = grid[10 + i][8] = bit
    grid[17][8] = 1
    for col in range(24, 0, -2):
        right = col - (col <= 6)
        for row in range(25):
            y = row if col % 4 else 24 - row
            for x in (right, right - 1):
                if grid[y][x] is None:
                    grid[y][x] = int(next(stream, "0")) ^ int((x + y) % 2 == 0)
    path = "".join(
        f"M{x + 4} {y + 4}h1v1h-1z"
        for y, row in enumerate(grid)
        for x, v in enumerate(row)
        if v
    )
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 33 33" shape-rendering="crispEdges"><rect width="33" height="33" fill="white"/><path d="{path}"/></svg>'
