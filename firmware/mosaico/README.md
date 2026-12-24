# Building ToothPaste for the ESP-Mosaico (ESP32-S31)

On the ESP-Mosaico, ToothPaste runs as an **app ("Idea")** next to the board's
retained launcher, **Vibe Mode**. You don't flash it with `idf.py flash`: you build an
install bundle (`.irisfw`) and Vibe Mode installs it. The build also needs a specific
ESP-IDF commit and Mosaico's own tools, so it is a bit more involved than the S3 builds.

## One-time setup

### 1. Mosaico workspace

Clone Espressif's Mosaico workspace with its submodules (the tools, ESP-Iris and the
board support package are pinned there):

```sh
git clone --recurse-submodules https://github.com/esp-mosaico/esp-mosaico-vibe
```

The build only needs the path to its `esp-mosaico-utils` submodule:

```sh
export MOSAICO_UTILS_ROOT=/path/to/esp-mosaico-vibe/submodule/esp-mosaico-utils
```

### 2. ESP-IDF at Mosaico's pinned commit

Use the exact commit named in esp-mosaico-vibe's README
(`7b9cc1ac79f865983f59bb8ff3ff43eb74ff1dbe` at the time of writing), **not** a
release such as v6.2-beta1. On v6.2-beta1 the firmware builds but the screen stays
black: that release's `esp_lcd` no longer splits large SPI transfers, so the
display's first frame is rejected.

With the ESP-IDF Installation Manager, alongside the IDF used for the S3 builds:

```sh
eim install -i 7b9cc1ac79f865983f59bb8ff3ff43eb74ff1dbe --version-name mosaico-idf -t esp32s31
```

### 3. Python environment for ESP-Iris

Packing the install bundle runs ESP-Iris's host tools, which need their own pinned
Python dependencies (Python 3.12 works):

```sh
python3 -m venv ~/.venvs/esp-iris
~/.venvs/esp-iris/bin/pip install -r "$MOSAICO_UTILS_ROOT/ESP-Iris/components/esp_iris/tools/requirements.lock"
export ESP_IRIS_PYTHON=~/.venvs/esp-iris/bin/python
```

## Build

From `firmware/`, with `MOSAICO_UTILS_ROOT` and `ESP_IRIS_PYTHON` set:

```sh
source ~/.espressif/tools/activate_idf_mosaico-idf.sh
IDF_TARGET=esp32s31 idf.py --preview -B build-mosaico -DSDKCONFIG=build-mosaico/sdkconfig \
    -DTOOTHPASTE_MOSAICO=ON build system-update-bundle
```

- `--preview` is needed because the ESP32-S31 is still a preview target.
- `-B build-mosaico -DSDKCONFIG=...` keeps the Mosaico build and its generated config
  apart from the S3 build's `build/` and `sdkconfig`.
- `-DTOOTHPASTE_MOSAICO=ON` switches the project to the Mosaico app build. It uses
  `sdkconfig.defaults.mosaico` on its own (not `sdkconfig.defaults`, which is tuned for
  the S3 boards) and resolves components into `dependencies.mosaico.lock`.
- `system-update-bundle` produces the file to install:
  `build-mosaico/ToothPaste-system-update.irisfw` (app, screen UI and partition table).

`managed_components/` is shared with the S3 builds; switching between the two
re-resolves it.

## Install

1. Put the board in Vibe Mode: hold the **AI** button while powering it on.
2. From the esp-mosaico-vibe workspace:

   ```sh
   python mosaico.py iris system-update --bundle /path/to/ToothPaste/firmware/build-mosaico/ToothPaste-system-update.irisfw
   ```

The board reboots into ToothPaste. The command then ends with
`outcome_unknown ... healthy acceptance was not observed`: **that is expected.**
ToothPaste takes the board's USB port for its keyboard and mouse, so ESP-Iris runs
over UART (GPIO58/59), and the installer can no longer see the app over USB to
confirm it. Check that the host shows a `cafe:0001 ToothPaste Receiver` USB device.

Hold **AI** while powering on to get back to Vibe Mode, for example to install again.

## Package as an Idea

An installed bundle carries no name or icon, so Vibe Mode shows a generic Idea icon
for it. The name, description and ToothPaste icon come from the Ideas release ZIP
(the "Idea file"), described by `firmware/mosaico-ideas.json`.

Packaging needs a few extra host tools:

```sh
sudo apt install libraqm0   # text shaping for the on-device name and description
python3 -m venv ~/.venvs/mosaico-ideas
~/.venvs/mosaico-ideas/bin/pip install -r "$MOSAICO_UTILS_ROOT/mosaico-tools/requirements-ideas.txt"
~/.venvs/mosaico-ideas/bin/pip install -r "$MOSAICO_UTILS_ROOT/ESP-Iris/components/esp_iris/tools/requirements.lock"
```

Then, after building the bundle, from the esp-mosaico-vibe workspace:

```sh
~/.venvs/mosaico-ideas/bin/python mosaico.py project package \
    --project /path/to/ToothPaste/firmware --output ToothPaste-idea.zip
```

Uploading it to the Ideas site also needs `project.category_id` in
`mosaico-ideas.json`: a category ID from the site's
`/api/v1/categories?group=software` endpoint.

## On the device

- **Pairing:** hold the AI button for 10 seconds, or use the Pair button on screen.
- **Screen brightness:** follows Vibe Mode's Brightness setting, read each time
  ToothPaste starts (80% if never set).
- **Screen timeout:** follows Vibe Mode's Screen timeout setting too (60 seconds if never
  set, and never if it's 0). The screen dims to 5% instead of turning off.
  Press the AI button or touch the screen to light it again; that first touch doesn't
  press anything. It stays lit during pairing.
- **Logs:** go to UART0 (GPIO58 TX / GPIO59 RX, 115200 baud), not USB.

## Files

| Path | Purpose |
|---|---|
| `firmware/sdkconfig.defaults.mosaico` | Mosaico build settings, following Mosaico's app template |
| `firmware/mosaico/partitions.csv` | Vibe Mode's fixed flash layout; do not change it |
| `firmware/components/mosaicoUI/` | The screen: GSP scene (`ui/main.json`), controller and display setup |
| `firmware/main/mosaico_screen.cpp` | Connects the screen to ToothPaste's state, settings and pairing |
| `firmware/mosaico-ideas.json` | Idea name, description and icon (the screen's `ui/assets/logo.png`) |
| `firmware/mosaico/website/README.md` | Description page for the Ideas site |
| `firmware/dependencies.mosaico.lock` | Component versions for the Mosaico build, created by the first build |
