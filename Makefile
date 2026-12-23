include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-yamabiko
PKG_VERSION:=310.34
PKG_RELEASE:=2

# The core is the official static linux-arm64 binary from upstream releases.
# It is aarch64-only; the LuCI package itself is architecture independent.
PKG_SOURCE:=yamabiko-$(PKG_VERSION)-linux-arm64.tar.gz
PKG_SOURCE_URL:=https://github.com/AFK-in-RL/yamabiko/releases/download/v$(PKG_VERSION)
PKG_HASH:=4f4c5a6ebe949172ccf3976f0f8ec9bf37c2eef3d6d0b08168e87840392ecce4

PKG_MAINTAINER:=LovelyO0Sam
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-yamabiko
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI support for yamabiko (tsubasa) SOCKS client
  DEPENDS:=+luci-base @(aarch64)
  PKGARCH:=all
endef

define Package/luci-app-yamabiko/description
  LuCI page for the yamabiko (tsubasa) client in SOCKS5/HTTP proxy mode only.
  Multiple instances, one SOCKS/HTTP port each with its own server settings.
  No TUN, no routes and no DNS changes on the router; LAN devices use the
  proxy ports. Includes a core updater that downloads through its own SOCKS.
endef

define Package/luci-app-yamabiko/conffiles
/etc/config/yamabiko
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	tar xzf $(DL_DIR)/$(PKG_SOURCE) -C $(PKG_BUILD_DIR) --strip-components=1
endef

define Build/Compile
endef

define Package/luci-app-yamabiko/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/yamabiko $(1)/usr/bin/yamabiko
	$(CP) ./root/* $(1)/
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/yamabiko.js $(1)/www/luci-static/resources/view/
	chmod 755 $(1)/etc/init.d/yamabiko $(1)/usr/libexec/yamabiko-update $(1)/usr/libexec/yamabiko-migrate $(1)/etc/uci-defaults/99-luci-yamabiko
endef

define Package/luci-app-yamabiko/postinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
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
endef

define Package/luci-app-yamabiko/prerm
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
/etc/init.d/yamabiko stop 2>/dev/null
/etc/init.d/yamabiko disable 2>/dev/null
exit 0
endef

define Package/luci-app-yamabiko/postrm
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
rm -f /tmp/luci-indexcache
rm -rf /tmp/luci-modulecache
/etc/init.d/rpcd reload 2>/dev/null
exit 0
endef

$(eval $(call BuildPackage,luci-app-yamabiko))
