# Haze Tweaks

A jinsb tweak source. Add this address in the app's **Sources** tab:

    https://hazerbvisor.github.io/haze-tweaks/

(or the raw fallback: `https://raw.githubusercontent.com/hazerbvisor/haze-tweaks/main/docs/`)

## Tweaks

### Horizontal Island

A horizontal Dynamic Island for **iPad in landscape**, centered at the top of the screen.

- Black pill at the top center, shown while there is an active activity.
- With no activity, the pill appears when you touch the top center and hides again after a moment.
- Tap or long-press an activity pill to expand it; tap it again (or swipe up) to collapse it.
- Touches outside the island pass through to the Home Screen or app underneath; touches on the
  pill/card are captured even over apps. The compact Now Playing pill supports swipe left/right
  for next/previous track.
- **Now Playing:** artwork, title, artist/album, progress bar and times, previous / play-pause / next,
  and an animated waveform.
- **Timers:** Clock's running timer appears as a Live Activity pill/card. An optional experimental
  countdown mode (**Clock timer countdown**) reads MobileTimer; it is off by default because that
  cross-process timer call is not safe on every build.
- **Live Activities:** scheduled apps' ActivityKit items as a clean compact pill and expanded card with
  the app name and a matching SF Symbol (calls, maps, delivery, hotspot, AirDrop, and so on).
- **Charging and battery:** a brief native-style charging animation with bolt and percentage on plug-in.
- **Volume HUD:** replaces the system volume HUD with a compact speaker, bar and percentage in the island.
- **Screen recording:** red dot and elapsed time in the island.
- Settings are in **Tweaks → Horizontal Island** after installing: per-feature switches, scale, top
  offset, and whether to replace the stock volume HUD.

Only shown in landscape; in portrait the window hides itself. Built for iPad Air M4 (iPad16,8) on
iPadOS 27.0.1.

#### Limits of the jinsb script runtime

A source tweak runs as JavaScript in SpringBoard. The island is our own window, so Now Playing,
timers, charging, volume, screen recording and Live Activity presence are mirrored by the tweak.
Real WidgetKit/SwiftUI Live Activity views from each app cannot be re-rendered from JavaScript, so
an app Live Activity shows the app name/icon and a compact card rather than the app's own layout.
The native Dynamic Island itself is gated by the device tree (`island-notch-location`), not just
MobileGestalt, so it cannot simply be switched on from a script tweak.

## Credits

The overlay architecture and interaction design are adapted from these MIT-licensed open-source tweaks:

- [Syzygy](https://github.com/wallh4ck/Syzygy) by wallh4ck (MIT) — SpringBoard overlay, touch
  pass-through, media peek/player, charging and volume HUDs, spring timings.
- [DynamicIslandTweak](https://github.com/langshiyunyi/dynamicislandtweak) by DaFei (MIT) — compact /
  expanded states, media layout constants and gesture behaviour.

## Build the source

The source lives at the repository root (`source.json`, `tweaks/`, `icon.png`). The built source
served by GitHub Pages is in `docs/`.

    python3 tools/make_source.py . -o docs

## Licence

GPL-3.0 (`LICENSE`).
