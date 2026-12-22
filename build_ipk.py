#!/usr/bin/env python3
"""Build the .ipk without an OpenWrt SDK.

Downloads the official yamabiko linux-arm64 release tarball (SHA256 verified
against the pinned hash below, same as Makefile PKG_HASH), assembles
root/ + htdocs/ + core binary, and writes an OpenWrt ipk
(gzipped tar of debian-binary + control.tar.gz + data.tar.gz).

Usage: ./build_ipk.py [version-release]   e.g. ./build_ipk.py 310.29-1
"""
import hashlib, io, os, pathlib, sys, tarfile, time, urllib.request

CORE_VERSION = "310.29"
CORE_TARBALL = f"yamabiko-{CORE_VERSION}-linux-arm64.tar.gz"
CORE_URL = f"https://github.com/AFK-in-RL/yamabiko/releases/download/v{CORE_VERSION}/{CORE_TARBALL}"
CORE_SHA256 = "bb0856f1613292828a5ac7b94675ad4c324d102eaac9db296aa95238f6938232"

repo = pathlib.Path(__file__).resolve().parent
version = sys.argv[1] if len(sys.argv) > 1 else f"{CORE_VERSION}-1"
out = repo / f"luci-app-yamabiko_{version}_all.ipk"
cache = repo / ".cache"
cache.mkdir(exist_ok=True)
tarball = cache / CORE_TARBALL
if not tarball.exists():
    print(f"downloading {CORE_URL}")
    urllib.request.urlretrieve(CORE_URL, tarball)
digest = hashlib.sha256(tarball.read_bytes()).hexdigest()
if digest != CORE_SHA256:
    sys.exit(f"sha256 mismatch: {digest} != {CORE_SHA256}")
with tarfile.open(tarball) as tf:
    member = next(m for m in tf.getmembers() if m.name.endswith("/yamabiko") and m.isfile())
    core = tf.extractfile(member).read()

def tar_bytes(files):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.PAX_FORMAT) as tf:
        for name, data, mode in files:
            ti = tarfile.TarInfo(name)
            ti.size, ti.mode, ti.mtime = len(data), mode, int(time.time())
            ti.uid = ti.gid = 0
            ti.uname = ti.gname = "root"
            tf.addfile(ti, io.BytesIO(data))
    return buf.getvalue()

data_files = [("./usr/bin/yamabiko", core, 0o755)]
total = len(core)
for base, prefix in [(repo / "root", "./"), (repo / "htdocs", "./www/")]:
    for p in sorted(base.rglob("*")):
        if p.is_file():
            data = p.read_bytes()
            total += len(data)
            rel = prefix + str(p.relative_to(base))
            # force exec bits for scripts (a GitHub snapshot push may drop them)
            is_exec = os.access(p, os.X_OK) or rel.startswith(
                ("./etc/init.d/", "./etc/uci-defaults/", "./usr/libexec/"))
            data_files.append((rel, data, 0o755 if is_exec else 0o644))

control = f"""Package: luci-app-yamabiko
Version: {version}
Depends: libc, luci-base
Source: https://github.com/LovelyO0Sam/luci-app-yamabiko
License: MIT
Section: luci
Architecture: all
Installed-Size: {total // 1024}
Maintainer: LovelyO0Sam
Description: LuCI page for the yamabiko (tsubasa) client in SOCKS5/HTTP proxy mode only.
 Multiple instances, one SOCKS/HTTP port each with its own server settings.
 No TUN, no routes, no DNS changes on the router; LAN devices use the proxy ports.
 Bundles the official yamabiko {CORE_VERSION} linux-arm64 static binary (aarch64 only,
 despite Architecture: all, which avoids cortex-a53/a73 feed string mismatch).
"""
postinst = """#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0
/usr/libexec/yamabiko-migrate 2>/dev/null
/etc/init.d/yamabiko enable 2>/dev/null
uci -q batch <<-EOF >/dev/null
	delete ucitrack.@yamabiko[-1]
	add ucitrack yamabiko
	set ucitrack.@yamabiko[-1].init=yamabiko
	commit ucitrack
EOF
rm -f /tmp/luci-indexcache
rm -rf /tmp/luci-modulecache
/etc/init.d/rpcd reload 2>/dev/null
exit 0
"""
prerm = """#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0
/etc/init.d/yamabiko stop 2>/dev/null
/etc/init.d/yamabiko disable 2>/dev/null
exit 0
"""
postrm = """#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0
rm -f /tmp/luci-indexcache
rm -rf /tmp/luci-modulecache
/etc/init.d/rpcd reload 2>/dev/null
exit 0
"""
control_tar = tar_bytes([
    ("./control", control.encode(), 0o644),
    ("./conffiles", b"/etc/config/yamabiko\n", 0o644),
    ("./postinst", postinst.encode(), 0o755),
    ("./prerm", prerm.encode(), 0o755),
    ("./postrm", postrm.encode(), 0o755),
])
blob = tar_bytes([
    ("./debian-binary", b"2.0\n", 0o644),
    ("./data.tar.gz", tar_bytes(data_files), 0o644),
    ("./control.tar.gz", control_tar, 0o644),
])
out.write_bytes(blob)
print(out.name, len(blob), hashlib.sha256(blob).hexdigest())
