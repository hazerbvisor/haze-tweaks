# Haze Tweaks

A jinsb tweak source. Add this address in the app's **Sources** tab:

    https://hazerbvisor.github.io/haze-tweaks/

(or the raw fallback: `https://raw.githubusercontent.com/hazerbvisor/haze-tweaks/main/docs/`)

## Tweaks

### Horizontal Island

A horizontal Dynamic Island for **iPad in landscape**, centered at the top of the screen. Its overlay
and interaction model are a JavaScript port of the MIT-licensed **Syzygy** and **DynamicIslandTweak**
projects, adapted for iPad.

- Black pill at the top center; hidden until there is an activity or you touch the top center.
- Touches outside the island pass through to the Home Screen or app underneath; the island and its
  top-center touch hotspot capture touches even over apps.
- Tap or long-press to expand, tap again or swipe up to collapse; spring morph animations and
  lightweight haptics.
- **Now Playing (Atoll-style):** 50pt album art with shadow/rounded corners, title + artist tinted
  with the app's accent color, animated 4-bar visualizer, compact progress row with elapsed and
  `-remaining`, and a 5-slot control row (shuffle / previous / play-pause / next / repeat). Swipe
  left/right on the media card for next/previous track.
- **Notifications:** banner notifications are mirrored in the island with the app icon, title and
  message; tap to expand to two lines, swipe up/left or wait for the timeout to dismiss. Can be
  disabled in settings.
- **Live Activities:** ActivityKit items show the real app icon where available, app name and a
  clean expanded card.
- **Timers:** Clock's running timer with a live countdown (optional experimental MobileTimer mode;
  otherwise it appears as a Live Activity card).
- **Charging:** native-style green bolt + percentage animation for a few seconds on plug-in.
- **Volume HUD:** speaker icon, bar and percentage; replaces the stock volume HUD.
- **Screen recording:** pulsing red dot and elapsed time.
- Settings: per-feature switches (media, notifications, notifications duration, Live Activities,
  charging, volume, replace stock HUD, recording), scale, top offset, optional Clock timer countdown.

Only shown in landscape; in portrait the window hides itself. Built for iPad Air M4 (iPad16,8) on
iPadOS 27.0.1.

#### Limits of the jinsb script runtime

A source tweak runs as JavaScript in SpringBoard. The island is our own window, so Now Playing,
timers, charging, volume, screen recording, notification banners and Live Activity presence are
mirrored by the tweak. Real WidgetKit/SwiftUI Live Activity views from each app cannot be re-rendered
from JavaScript, so an app Live Activity shows the app name/icon and a compact card rather than the
app's own layout. The native Dynamic Island itself is gated by the device tree
(`island-notch-location`), not just MobileGestalt, so it cannot simply be switched on from a script
tweak.

## Changelog notes

### 1.2.0

- Ported the media player's visual design from **Atoll** (GPL-3.0): Atoll's Dynamic Island
  proportions (50pt artwork, title/artist stack, accent-tinted visualizer and progress, elapsed /
  `-remaining` progress row, 5-slot control row with shuffle/repeat), compact two-line title/artist
  pill, neutral artwork placeholder and app-icon fallback.

### 1.1.1

- Robust iOS 27 Now Playing metadata extraction (case-insensitive keys, bundle id from the
  now-playing info, app-name fallback, artwork/app-icon fallback) and a one-time log of the
  now-playing keys/parsed fields.
- Hide progress/remaining-time UI when the duration is unknown instead of showing `-0:00` and a
  stuck knob.
- Fixed expanded-control hit zones (large bottom row zones) and update the play/pause glyph without
  rebuilding the card, so clicking controls no longer collapses/morphs the island.
- Cleaner compact/expanded morph: the old content stays during the shape animation and the new
  layout is swapped in near the end.
- Skip generic Live Activity cards from media apps (the Now Playing card handles them), keep media
  visible through track changes, and resolve friendly app names from bundles.

## Credits

- [Atoll](https://github.com/Ebullioscopic/Atoll) by Ebullioscopic and contributors (GPL-3.0) —
  media player visual design, Dynamic Island proportions and player layout adapted into JavaScript.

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
