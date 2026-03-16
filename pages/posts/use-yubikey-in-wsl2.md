---
title: 在 WSL2 下使用 YubiKey
date: 2026-03-16
duration: 5min
---

> [!WARNING]
> WSL2 默认内核缺少 `CONFIG_HIDRAW` 和 `CONFIG_USB_HIDDEV` 支持，`pcscd` 无法以普通用户身份访问智能卡设备。本文的方案需要通过 `sudo` 使用 GPG，且每次插拔 YubiKey 后需手动重启 `pcscd`。如需完整支持，请参阅文末的[自定义内核](#自定义-wsl2-内核（可选）)章节。

WSL2 运行在虚拟机中，无法直接访问宿主机的 USB 设备。要在 WSL2 里使用 YubiKey，需要借助 `usbipd-win` 将 USB 设备从 Windows 转发到 WSL2，再在 WSL2 中安装相应的工具来与 YubiKey 交互。

## 安装 usbipd-win

在 Windows 端安装 `usbipd-win`，用于将 USB 设备共享到 WSL2：

```powershell
winget install usbipd
```

## 安装 WSL2 端依赖

WSL2 端需要安装 USB/IP 客户端工具和智能卡相关的包（这里以 Arch Linux 为例）：

```bash
paru -S usbutils pcsclite ccid opensc yubikey-manager
```

启用 `pcscd` 服务：

```bash
sudo systemctl enable --now pcscd.socket
```

> 需要在 `/etc/wsl.conf` 中设置 `[boot] systemd=true` 以使用 systemd。

## 转发 YubiKey 到 WSL2

在 Windows 端（需要管理员权限）列出所有 USB 设备：

```powershell
usbipd list
```

输出类似如下：

```
Connected:
BUSID  VID:PID    DEVICE                                                        STATE
1-1    1050:0407  USB Input Device, Microsoft Usbccid Smartcard Reader (WUDF)   Not shared
2-1    046d:c52b  Logitech USB Input Device, USB Input Device                   Not shared
...
```

其中 `VID:PID` 列的 VID（Vendor ID）是 USB 厂商标识，`1050` 是 Yubico 的 VID。找到对应的 Bus ID 后，绑定并附加到 WSL2：

```powershell
usbipd bind --busid <busid>
usbipd attach --wsl --busid <busid>
```

但 Bus ID 会随插入的 USB 口变化。更好的方式是用脚本自动识别 YubiKey 并附加，创建 `~\.local\scripts\attach-yubikey.ps1`：

```powershell
# 创建目录
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.local\scripts"
```

```powershell
# ~\.local\scripts\attach-yubikey.ps1
$device = usbipd list | Select-String "1050:" | ForEach-Object {
    if ($_ -match "^(\S+)") { $matches[1] }
}

if ($device) {
    usbipd bind --busid $device 2>$null
    usbipd attach --wsl --busid $device --auto-attach
} else {
    Write-Host "YubiKey not found"
}
```

`--auto-attach` 会持续监听设备插拔并自动重新附加。可以通过 Windows 计划任务实现开机自启：

```powershell
$scriptPath = "$env:USERPROFILE\.local\scripts\attach-yubikey.ps1"
$action = New-ScheduledTaskAction `
    -Execute "powershell.exe" `
    -Argument "-WindowStyle Hidden -File `"$scriptPath`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
Register-ScheduledTask -TaskName "Auto Attach YubiKey to WSL" `
    -Action $action -Trigger $trigger -RunLevel Highest
```

在 WSL2 中验证设备是否可见：

```bash
$ lsusb | grep -i yubi
Bus 001 Device 002: ID 1050:0407 Yubico.com Yubikey 4/5 OTP+U2F+CCID
```

## 配置 GPG 智能卡

如果你的 YubiKey 配置了 OpenPGP，可以通过 GPG 使用它。

在 WSL2 中，`scdaemon` 默认通过 CCID 直连 USB 设备，但这条路径在 USB 转发场景下通常无法工作。需要让它改走 `pcscd`：

```ini
# ~/.gnupg/scdaemon.conf
disable-ccid
```

重启 GPG 相关服务：

```bash
gpg-connect-agent "scd killscd" /bye
gpg-connect-agent reloadagent /bye
```

由于默认内核的限制，每次插拔 YubiKey 后需要重启 `pcscd`，且必须通过 `sudo` 使用 GPG：

```bash
sudo systemctl restart pcscd.service
sudo gpg --card-status
```

如果能正确显示卡片信息，说明 YubiKey 已经可以使用。

### 将 GPG 用作 SSH Agent

YubiKey 上的 Authentication 子密钥可以用作 SSH 密钥。启用 GPG Agent 的 SSH 支持：

```bash
# ~/.config/environment.d/20-gpg-agent.conf
SSH_AUTH_SOCK=${XDG_RUNTIME_DIR}/gnupg/S.gpg-agent.ssh
```

在 GPG Agent 配置中启用 SSH 支持：

```ini
# ~/.gnupg/gpg-agent.conf
enable-ssh-support
```

重启 GPG Agent：

```bash
gpg-connect-agent reloadagent /bye
```

验证 SSH 密钥是否可用：

```bash
ssh-add -L
```

## 常见问题

### GPG 提示 "No such device"

`scdaemon` 默认使用 CCID 直连，在 WSL2 的 USB 转发场景下不可用。确认 `~/.gnupg/scdaemon.conf` 中已添加 `disable-ccid`，然后重启服务：

```bash
gpg-connect-agent "scd killscd" /bye
gpg-connect-agent reloadagent /bye
```

### GPG 提示 "Service is not running"

`pcscd` 服务未启动，或者通过 socket 激活未能成功拉起。手动启动服务：

```bash
sudo systemctl start pcscd.service
```

如果 `pcscd` 已在运行但仍然报错，可能是权限问题——`pcscd` 的客户端授权检查拒绝了非 root 用户。可以尝试用 `sudo` 验证：

```bash
sudo gpg --card-status
```

如果 `sudo` 下能正常工作，说明是 polkit 授权问题。可以添加一条 polkit 规则允许当前用户访问：

```javascript
// /etc/polkit-1/rules.d/99-pcscd.rules
polkit.addRule(function(action, subject) {
    if (action.id == "org.debian.pcsc-lite.access_pcsc" &&
        subject.isInGroup("wheel")) {
        return polkit.Result.YES;
    }
});
```

然后重启 `pcscd`：

```bash
sudo systemctl restart pcscd.service
```

### pcscd 无法识别 YubiKey

确认 `ccid` 驱动已安装，检查 USB 设备是否已正确附加：

```bash
lsusb | grep -i yubi
```

如果设备不可见，回到 Windows 端重新执行 `usbipd attach`。

## 自定义 WSL2 内核（可选）

上述方案的种种限制（需要 `sudo`、手动重启 `pcscd`、不稳定）根源在于 WSL2 默认内核没有启用 `CONFIG_HIDRAW` 和 `CONFIG_USB_HIDDEV`。没有这两个选项，内核不会为 USB 智能卡设备创建 `/dev/hidraw*` 等设备节点，`pcscd` 的 CCID 驱动也就无法正常工作。

如果你经常使用 YubiKey，建议编译自定义内核，启用这两个选项后可以实现：

- 普通用户直接使用 `gpg --card-status`，无需 `sudo`
- `pcscd` 自动检测设备插拔，无需手动重启
- 整体体验与原生 Linux 一致

具体步骤可以参考以下资源：

- [WSL Issue #10581: Enable CONFIG_HIDRAW & CONFIG_USB_HIDDEV](https://github.com/microsoft/WSL/issues/10581)
- [LGUG2Z/custom-wsl2-linux-kernel](https://github.com/LGUG2Z/custom-wsl2-linux-kernel) — 提供预编译的自定义内核
- [Yubikey Passthrough on WSL2 With Full FIDO2 Support](https://lgug2z.com/articles/yubikey-passthrough-on-wsl2-with-full-fido2-support/) — 完整的编译和配置指南