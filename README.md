# luci-app-yamabiko

把 [AFK-in-RL/yamabiko](https://github.com/AFK-in-RL/yamabiko) 的 client 做成
OpenWrt LuCI 页面，只跑 **SOCKS5 / HTTP 代理模式**，给家里其它电脑用。
在 SBE1V1K（QSDK / OpenWrt 24.10）上实测。

- 路由器上**不建 TUN、不改路由、不改 DNS**，路由器自己的流量不走隧道；
  只有主动连到 SOCKS/HTTP 端口的设备走 yamabiko -> tsubasa 出口。
- **多实例**：LuCI 里点「添加实例」就能同时开多个端口，每个实例一套独立的
  服务器设置（exits/密码/transport/look/FEC/obfs/streams/监听端口…），
  编辑弹窗里按 基本 / SOCKS入站 / 传输 / FEC·obfs·streams / 高级 分页签（页面中文）。
  新增实例会自动继承第一个实例的设置，监听端口与隧道内地址自动递增，只需改名字/exits/密码。
- SOCKS5 支持 UDP ASSOCIATE；SOCKS5 与 HTTP CONNECT 共用同一个端口。
- 只接受路由器所在私网的连接（上游强制），误开端口转发也不会变成开放代理；
  可选给每台设备发 key（代理密码），或只给指定 IP 免 key。
- **日志**：页面底部「日志」面板显示核心日志最近 200 行（系统日志过滤，多实例按 PID 区分），可手动/自动（5 秒）刷新，也可看核心更新日志。排查连接问题先在实例「高级」打开「详细日志」重启后再看。
- **更新核心**：页面上有「检查核心更新 / 立即更新核心」，通过自己某个实例的
  SOCKS 端口去 GitHub 下载最新 yamabiko release，校验 SHA256 后替换
  `/usr/bin/yamabiko`（旧核心留 `.bak`）并重启服务。需要 `curl` + `ca-bundle`
  （`opkg install curl ca-bundle`）。
- 上游限制：SOCKS 模式只认 `exits`（`name=host:port`）+ 统一密码，
  **不支持 nodes / 订阅链接**（TUN 模式才支持）。
- 内置核心 **314.72**（310 代 wire protocol 2）：与任意 310/312/313 代服务端
  互通，314 的收益需服务端也升到 314。已有实例参数不用改（udp、paths、
  fec_min 等原样），装完直接复测。
  314.03 修了几个安全问题（服务端可借面板拿到其它节点密码、出口一包
  打死/挂住客户端、control socket 建不了时配置可被本机任意程序读等），
  客户端应升到 314.03 以上；314.72 非安全修复：网络按连接限速（每条
  连接传多了就压到很低）时客户端主动换新连接顶替最差的那条，出口服务端
  也升到 314.72 时接新连接更快；新增 `[ads]` 广告/追踪拦截默认关，本插件
  不加对应 LuCI 字段，不填即不拦截。314.67 会话以记住的线路速度起步、look
  丢包时一 RTT 建连、多出口按站点应答快慢选（默认会经每个出口问一次
  1.1.1.1/cdn-cgi/trace，`ask-where = false` 可关，本插件不加该字段）、
  新增 `knock` / `route.mode` / `route.auto` / lanes 按国家与多出口并行，
  本插件不加对应 LuCI 字段（SOCKS 模式用不到，不填即上游默认）。
  313.70 修了 ≤313.43 有密码可停服务器的安全洞，服务端与客户端都应升到
  313.70 以上；313.43 的 streams 首访少一 RTT 需两端 ≥313.43。
  313.90/313.91 新增 server-ports（只走指定 UDP 端口）、look-name 多个
  逗号分隔、renew-flows，本插件不加对应 LuCI 字段（现有实例用不到，
  不填即上游默认行为）；313.90 的抗切断续连需服务端也升到 313.90 以上。
  313.33 起 control 端口只读状态（/status 等），写操作走配置旁的 unix socket，
  本插件不调用 control API，不受影响；新增 let-in / names.at-once 字段不加
  LuCI（SOCKS 模式用不到，at-once 默认开随核心生效）。
  313 上游新增 mesh 组网与核心自更新，本插件不加对应 LuCI 功能（SOCKS
  模式用不到）；`[obfs] prefix` 上游建议去掉（`tls` 前缀可被一条规则识别），
  已有实例填 `none` 的不受影响；`[fec]` 的 gen/min/target 对 313 服务端
  不再生效（两端自适应），对 312 及更早服务端仍按填写值。
- 核心是官方 release 的 `linux-arm64` 静态二进制（SHA256 校验）；
  ipk 架构写 `all` 是为了绕开 QSDK 源 aarch64_cortex-a73 / a53 两种架构字符串，
  实际只适用于 aarch64 设备。

## 安装

从 [Releases](https://github.com/LovelyO0Sam/luci-app-yamabiko/releases) 下载 ipk：

```sh
opkg install /tmp/luci-app-yamabiko_314.72-1_all.ipk
```

或 LuCI「系统 -> 软件包 -> 上传软件包」。装完刷新 LuCI，在「服务 -> Yamabiko」
里配置。旧版（单实例）配置会在安装时自动迁移成第一个实例，不会丢。

自己打包（不需要 SDK，会下载并校验官方核心）：

```sh
./build_ipk.py 314.72-1
```

也可以放进 OpenWrt SDK 的 `package/` 下用自带的 `Makefile` 编译。

## 配置要点

- 传输页可调 `report`（路径记分卡写日志间隔，空=关闭，如 `1h`；不是选路
  反馈间隔）、`autotune`（obfs 前缀自调间隔，空=关闭）、`policy`
  （auto/padup/split，默认 auto）、`calibrate`（默认开）、`reorder`（默认开）。
- 每个实例：Exits 一行一个 `hk=hk.example.com:15300`，多个自动故障切换；
  密码与服务器端 `TSUBASA_PASSWORD` 一致。
- 多个实例监听端口必须不同；服务器用 `-multi` 时每个实例 inner address 也要不同
  （如 10.9.0.2/24、10.9.0.3/24）。
- 上传限速 `max-rate`（传输页签，如 `70M`，空=不限）：客户端管上传方向，
  下载方向由服务器 `-max-rate` 管，两边各管一个方向。
- IPv6：基本页签「IPv6 模式」`block`（默认，拒绝）/`direct`（直连）/`tunnel`（走隧道）。
  tunnel 时隧道内地址写双栈 `10.77.0.2/24,fd77::2/64`，服务器须开 IPv6 网关
  （如 `-tun-addr 10.77.0.1/24,fd77::1/64`）；新增实例双栈地址自动递增。
- 端口跳跃：传输页签有 `hop`（空=上游默认：选了 look 时 15m、没选永不；填 `0`=永不）。
  服务器监听端口范围（`tsubasa-tun -listen :15300-15307`）时 exits 填起始端口即可，
  yamabiko 会在范围内试探并把流量切到丢包更少的端口，paths 是最多承载流量的路径数。
- FEC / streams 两端都要开，例如服务器
  `tsubasa-tun -mode server -tun-addr 10.9.0.1/24 -gateway -fec -streams -multi`。
  obfs / look 客户端二选一即可，312.25 起服务端不用再设 `-obfs`/`-look`；
  连旧服务端时仍须两边一致。
- 保存并应用会自动重启全部实例。生成的 TOML 在 `/var/etc/yamabiko-<实例>.toml`
  （每次启动由 UCI 生成，不要手改）；日志 `logread -e yamabiko`。
- 控制 API 只监听 127.0.0.1（默认 9301 起按实例递增）。

## 其它电脑怎么用

代理填 `路由器LAN地址:实例端口`，类型 SOCKS5（或 HTTP）。
域名要走远程 DNS（socks5h / 应用里的「远程解析」），DNS 才会进隧道。
无 key 时私网设备直接可用；加了 device key 后，用户名随便填、密码填 `yb_...` key。
生成 key：路由器上 `yamabiko -config /var/etc/yamabiko.toml -new-key pc`，
把打印的 key 以 `pc=yb_...` 抄回 LuCI 对应实例的 Device keys 里。

## 卸载

```sh
opkg remove luci-app-yamabiko
```

`/etc/config/yamabiko` 是 conffile，卸载后可能保留，手动删即可。

## 许可证

LuCI 页面与脚本为 MIT（见 LICENSE）。打包的 yamabiko 核心来自上游，
为 PolyForm Noncommercial 1.0.0（见 `root/usr/share/yamabiko/LICENSE`），
仅供个人非商业使用。
