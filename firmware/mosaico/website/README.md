# 🪥 ToothPaste Mosaico [GitHub 260 ⭐](https://github.com/Brisk4t/ToothPaste) [Web App 🌐](https://www.toothpasteapp.com)

**ToothPaste** allows a user to transmit **AES-256** encrypted keyboard and mouse commands to any USB-compatible device wirelessly, without the need for specialized drivers or extensive set-up using WEB-BLE and an ESP-Mosaico.

![ToothPaste Mosaico Cover](images/ToothPaste_Mosaico.png)

---

## 📑 Table of Contents

- [❓ The Problem](#-the-problem)
- [🎬 See it in action](#-see-it-in-action)
- [⭐ How it works Pt. 1](#-how-it-works-pt-1)
- [⭐⭐ How it works Pt. 2](#-how-it-works-pt-2)

---

## ❓ The Problem

The core idea was to eliminate the need for complicated and lengthy login flows for one-off cases where a keyboard would normally be required or is the **only device that is supported** (BIOS, air-gapped systems, shady back-alley computers where you don't want to install your password manager etc.).

This means existing solutions like [KDE Connect](https://github.com/KDE/kdeconnect-kde) are non-starters since, at the very least, they require both devices to run a compatible operating system and allow installing third-party software.

The obvious answer then, is to use an interface system that is universally supported - USB. Specifically the USB **Human Interface Device (HID)** standard. Almost every USB-host compatible device supports using a keyboard as means of controlling it and, because this is presumed to be a direct extension of a user, it is implicitly trusted (*keyboards don't have passwords because how would you enter the password* 😐).

The [USB Rubber Ducky by Hak5](https://hak5.org/products/usb-rubber-ducky?variant=39874478932081) used this exact idea to spark a security arms-race to exploit devices, but that doesn't have to be the only reason to use it (but you absolutely still can \**wink*\*).

---

## 🎬 See it in action

### 💻 [ToothPaste on a Desktop Browser, controlling an iPad](https://github.com/Brisk4t/ToothPaste/blob/main/web/public/ToothPasteDemoGif.gif)

### 📱 [ToothPaste on a Mobile Browser, controlling a remote Linux Machine](https://github.com/Brisk4t/ToothPaste/blob/main/web/public/ToothPasteDemoMobile.gif)

---

## ⭐ How it works Pt. 1

I wanted ToothPaste to be quick to use without much prior setup. While having a native app would make the experience of quickly switching between local and remote commands easy, that's a future-me problem. The quickest way to do this, while still letting it be semi cross-platform, was [**Web BLE**](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API).

### What is Web BLE?

If you're familiar with projects like [WLED](https://kno.wled.ge/) or [VIA](https://usevia.app/) you've already interacted with the [Web API](https://developer.mozilla.org/en-US/docs/Web/API), this is almost exclusively a chromium-only feature which is why the **ToothPaste Webapp** itself doesn't work on non-chromium browsers like Firefox.

Essentially Web BLE allows us to use a system's Bluetooth hardware inside a browser, eliminating the need for custom OS-specific APIs and custom apps to use them.

---

## ⭐⭐ How it works Pt. 2

The other (and more fun) part of the ToothPaste solution is the hardware itself. Since the ESP-Mosaico has both USB and BLE (along with a screen that ToothPaste uses to show its connection status and pairing code) in one package, there's no extra hardware needed: ToothPaste runs directly on the Mosaico.

Since we're transferring some potentially sensitive information over a **very** open protocol, every command is **AES-256** encrypted between the browser and the Mosaico.
