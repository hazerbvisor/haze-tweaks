// Horizontal Island - a horizontal Dynamic Island for iPad, in landscape, at the top center.
//
// Runs in SpringBoard as a jinsb script tweak. It draws a black pill in its own UIWindow above the
// status bar and mirrors the activities an iPhone shows in its Dynamic Island:
//   * Now Playing (artwork, title/artist, progress, previous / play-pause / next, live waveform)
//   * Timers (Clock's running timer, when MobileTimer is reachable)
//   * Live Activities (ActivityKit items from apps; app name, icon and a clean generic card)
//   * Charging and battery
//   * Volume HUD (replaces the system HUD)
//   * Screen recording indicator
//
// In portrait the island is hidden. With no activity the island is hidden; touching the top center
// reveals the black pill for a moment. With an activity it stays visible in its compact form. Tap
// or long-press an activity pill to expand it; tap it again (or swipe up) to collapse.

const TAG = 0x4849534C;              // 'HISL'
const BASE_HEIGHT = 37;
const POLL = 0.25;                   // seconds
let active = true;

// ---------------------------------------------------------------------------
// Small helpers around the jinsb bridge
// ---------------------------------------------------------------------------
const classes = {};
function K(name) {
  if (!(name in classes)) {
    try { classes[name] = cls(name); } catch (e) { classes[name] = null; }
  }
  return classes[name];
}

let callErrorCount = 0;
function call(obj, sel, args, fallback) {
  if (!obj) return fallback;
  try { return obj.call(sel, ...(args || [])); } catch (e) {
    if (callErrorCount < 12 && pref("verbose")) { callErrorCount++; log("HI call " + sel + ": " + e); }
    return fallback;
  }
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function num(v, fallback) { const n = Number(v); return isFinite(n) ? n : fallback; }
function bool(v, fallback) {
  if (v === undefined || v === null) return !!fallback;
  return !!v;
}
function nowSec() { return Date.now() / 1000; }
function verboseLog(...a) { if (pref("verbose")) log(...a); }

function formatTime(seconds) {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  seconds = Math.floor(seconds);
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? h + ":" + mm + ":" + ss : mm + ":" + ss;
}

// Colors are cached so ticks do not allocate new objects.
const colorCache = {};
function white(a) {
  a = a === undefined ? 1 : a;
  const k = "w" + a;
  if (!colorCache[k]) colorCache[k] = call(K("UIColor"), "colorWithWhite:alpha:", [1, a], null);
  return colorCache[k];
}
function black(a) {
  a = a === undefined ? 1 : a;
  const k = "b" + a;
  if (!colorCache[k]) colorCache[k] = call(K("UIColor"), "colorWithWhite:alpha:", [0, a], null);
  return colorCache[k];
}
function clearColor() {
  if (!colorCache.clear) colorCache.clear = call(K("UIColor"), "clearColor", [], null);
  return colorCache.clear;
}
function systemColor(name) {
  if (!colorCache[name]) colorCache[name] = call(K("UIColor"), name, [], null);
  return colorCache[name];
}
function rgb(r, g, b) {
  const k = "rgb" + r + g + b;
  if (!colorCache[k]) colorCache[k] = call(K("UIColor"), "colorWithRed:green:blue:alpha:", [r, g, b, 1], null);
  return colorCache[k];
}
function primaryColor() { return rgb(0.79, 0.82, 0.85); }     // #c9d1d9 (Syzygy)
function secondaryColor() { return rgb(0.545, 0.58, 0.62); }  // #8b949e
function accentColor() { return rgb(0.475, 0.753, 1.0); }     // #79c0ff
function chargingColor() { return rgb(0.188, 0.82, 0.345); }  // #30d158
function dangerColor() { return rgb(1.0, 0.27, 0.23); }

function mediaAccentColor() {
  const s = ((media.bundle || "") + " " + (media.appName || "")).toLowerCase();
  if (s.includes("spotify")) return rgb(0.114, 0.725, 0.329);
  if (s.includes("youtube") || s.includes("youtubelite")) return rgb(1.0, 0.0, 0.2);
  if (s.includes("tiktok") || s.includes("ugc.ame")) return rgb(0.996, 0.173, 0.333);
  if (s.includes("music") || s.includes("mediaplayer")) return rgb(0.98, 0.18, 0.28);
  if (s.includes("podcast")) return rgb(0.6, 0.2, 1.0);
  if (s.includes("soundcloud")) return rgb(1.0, 0.34, 0.0);
  if (s.includes("apple.maps") || s.includes("maps")) return rgb(0.2, 0.78, 0.35);
  return accentColor();
}

// App icon as SpringBoard has it (same private method NetHUD/DI use); nil falls back to SF Symbols.
const appIconCache = {};
function appIconForBundle(bundle) {
  if (!bundle) return null;
  if (bundle in appIconCache) return appIconCache[bundle];
  let img = null;
  try { img = call(K("UIImage"), "_applicationIconImageForBundleIdentifier:format:", [bundle, 2], null); } catch (e) { img = null; }
  appIconCache[bundle] = img || null;
  return appIconCache[bundle];
}

// One soft haptic for expand/collapse/transport, like Syzygy.
let hapticGen = null;
function haptic(style) {
  try {
    if (!hapticGen) {
      let gen = call(K("UIImpactFeedbackGenerator"), "alloc", [], null);
      if (!gen) return;
      hapticGen = call(gen, "initWithStyle:", [style === undefined ? 1 : style], gen);
    }
    if (hapticGen) { call(hapticGen, "prepare", [], null); call(hapticGen, "impactOccurred", [], null); }
  } catch (e) {}
}

// ---------------------------------------------------------------------------
// SpringBoard objects
// ---------------------------------------------------------------------------
let cachedApp = null;
function sbApp() {
  if (cachedApp) return cachedApp;
  const clsName = K("SpringBoard") ? "SpringBoard" : "UIApplication";
  const C = K(clsName);
  if (C) cachedApp = call(C, "sharedApplication", [], null);
  return cachedApp;
}

let cachedScene = null;
let cachedSceneRole = "";
function usableScene(s) {
  if (!s) return false;
  const wins = call(s, "windows", [], null);
  return Array.isArray(wins);
}

// SpringBoard has more than one window scene (its interface, the Dynamic Island/curtain, ...).
// Use the foreground application scene, whose root view turns with the interface (as NetHUD does).
function activeScene() {
  if (cachedScene) return cachedScene;
  const app = sbApp();
  if (app) {
    const scenes = call(app, "connectedScenes", [], null);
    if (scenes) {
      let arr = call(scenes, "allObjects", [], null);
      if (!Array.isArray(arr)) {
        const one = call(scenes, "anyObject", [], null);
        arr = one ? [one] : [];
      }
      let best = null, bestScore = -1, bestRole = "";
      for (const s of arr) {
        if (!usableScene(s)) continue;
        const session = call(s, "session", [], null);
        const role = session ? textValue(call(session, "role", [], "")) : "";
        const state = num(call(s, "activationState", [], 0), 0);
        // UISceneActivationStateForegroundActive is 0, ForegroundInactive 1, Background 2.
        let score = (role === "UIWindowSceneSessionRoleApplication" ? 4 : 0) + (state === 0 ? 2 : 0) +
          (bool(call(s, "isMainDisplayWindowScene", [], false), false) ? 1 : 0);
        if (score > bestScore) { bestScore = score; best = s; bestRole = role; }
      }
      if (best) { cachedScene = best; cachedSceneRole = bestRole; return best; }
    }
    const manager = call(app, "windowSceneManager", [], null);
    if (manager) {
      const scene = call(manager, "activeDisplayWindowScene", [], null);
      if (usableScene(scene)) { cachedScene = scene; return scene; }
    }
    const windows = call(app, "windows", [], null);
    if (Array.isArray(windows)) {
      for (const w of windows) {
        const s = call(w, "windowScene", [], null);
        if (usableScene(s)) { cachedScene = s; return s; }
      }
    }
  }
  const iconViews = views("SBIconView");
  if (iconViews && iconViews.length) {
    const w = call(iconViews[0], "window", [], null);
    const s = call(w, "windowScene", [], null);
    if (usableScene(s)) { cachedScene = s; return s; }
  }
  return null;
}

function screenGeometry() {
  let W = num(device.width, 1024), H = num(device.height, 768);
  const screen = call(K("UIScreen"), "mainScreen", [], null);
  const b = call(screen, "bounds", [], null);
  if (Array.isArray(b) && b.length >= 4) { W = num(b[2], W); H = num(b[3], H); }
  const scene = activeScene();
  let sceneOrientation = 0;
  if (scene) sceneOrientation = num(call(scene, "interfaceOrientation", [], 0), 0);
  const app = sbApp();
  let sbOrientation = 0;
  if (app) sbOrientation = num(call(app, "activeInterfaceOrientation", [], 0), 0);
  let deviceOrientation = 0;
  const dev = call(K("UIDevice"), "currentDevice", [], null);
  if (dev) deviceOrientation = num(call(dev, "orientation", [], 0), 0);
  // The root view of the foreground scene turns with the interface; its bounds are the host space our
  // views live in. UIScreen.bounds in SpringBoard can stay in the fixed portrait space.
  let haveRoot = false;
  if (ui && ui.rootView) {
    const rb = call(ui.rootView, "bounds", [], null);
    if (Array.isArray(rb) && rb.length >= 4 && num(rb[2], 0) > 0 && num(rb[3], 0) > 0) {
      W = num(rb[2], W); H = num(rb[3], H); haveRoot = true;
    }
  }
  // UIInterfaceOrientation: 1 portrait, 2 portrait upside down, 3 landscape right, 4 landscape left.
  // UIDeviceOrientation: 1 portrait, 2 upside down, 3 landscape left, 4 landscape right, 5 face up, 6 face down.
  let orientation = (sceneOrientation >= 1 && sceneOrientation <= 4) ? sceneOrientation
    : ((sbOrientation >= 1 && sbOrientation <= 4) ? sbOrientation : 0);
  let landscape;
  if (W > H) landscape = true;
  else if (orientation === 3 || orientation === 4) landscape = true;
  else if (orientation === 1 || orientation === 2) landscape = false;
  else landscape = deviceOrientation === 3 || deviceOrientation === 4;
  // Without a root view (before it exists) fall back to the turned screen dimensions.
  if (!haveRoot && landscape && W < H) { const t = W; W = H; H = t; }
  return { W, H, landscape, orientation, sceneOrientation, sbOrientation, deviceOrientation };
}

// ---------------------------------------------------------------------------
// State sampled from SpringBoard
// ---------------------------------------------------------------------------
const media = {
  active: false, playing: false, title: "", artist: "", album: "",
  appName: "", bundle: "", duration: 0, rate: 0,
  baseElapsed: 0, baseAt: 0, holdUntil: 0,
  trackKey: "", artKey: "", artImage: null, artTried: "",
  controller: null, sharedLookedUp: false, keysLogged: false, shuffleOn: false, repeatOn: false,
};

function getMediaController() {
  if (media.controller) return media.controller;
  if (media.sharedLookedUp) return null;
  media.sharedLookedUp = true;
  const C = K("SBMediaController");
  if (!C) return null;
  media.controller = call(C, "sharedInstance", [], null) || call(C, "sharedInstanceIfExists", [], null);
  return media.controller;
}

function firstBySuffix(dict, suffixes, exclude) {
  if (!dict || typeof dict !== "object" || dict.__h) return undefined;
  let keys;
  try { keys = Object.keys(dict); } catch (e) { return undefined; }
  for (const suf of suffixes) {
    const needle = String(suf).toLowerCase();
    for (const k of keys) {
      const lk = String(k).toLowerCase();
      if (exclude && exclude.test(lk)) continue;
      if (lk === needle || lk.endsWith(needle)) return dict[k];
    }
  }
  return undefined;
}

function friendlyBundleName(bundle) {
  const b = String(bundle || "");
  if (!b) return "";
  const last = b.split(".").pop() || b;
  const map = {
    Music: "Music", MediaPlayer: "Music", mobiletimer: "Clock", Podcasts: "Podcasts",
    YouTube: "YouTube", Spotify: "Spotify", TikTok: "TikTok", "com.apple.Maps": "Maps",
    MobileSMS: "Messages", MobileMail: "Mail", FaceTime: "FaceTime", mobilephone: "Phone"
  };
  if (map[b]) return map[b];
  if (map[last]) return map[last];
  return last.replace(/([a-z])([A-Z])/g, "$1 $2");
}

function textValue(v) {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  return "";
}

function numberValue(v) {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.length && isFinite(Number(v))) return Number(v);
  return NaN;
}

function mediaInfo(controller) {
  return call(controller, "_nowPlayingInfo", [], null);
}

function extractMedia(info) {
  const titleV = firstBySuffix(info, ["nowplayinginfotitle", "title"], /albumtitle|sorttitle|subtitle|artist/);
  const artistV = firstBySuffix(info, ["nowplayinginfoartist", "artist", "albumartist"], /sort/);
  const albumV = firstBySuffix(info, ["nowplayinginfoalbum", "album", "albumtitle"], /sort/);
  const durationV = firstBySuffix(info, ["nowplayinginfoduration", "duration", "totaltime"]);
  const elapsedV = firstBySuffix(info, ["nowplayinginfoelapsedtime", "elapsedtime", "elapsed"]);
  const rateV = firstBySuffix(info, ["nowplayinginfoplaybackrate", "playbackrate"]);
  const artV = firstBySuffix(info, ["nowplayinginfoartworkdata", "artworkdata"], /url|width|height|mime|type/);
  const bundleV = firstBySuffix(info, ["clientbundleidentifier", "nowplayinginfobundleidentifier", "bundleidentifier", "bundleid"]);
  return {
    title: textValue(titleV), artist: textValue(artistV), album: textValue(albumV),
    duration: numberValue(durationV), elapsed: numberValue(elapsedV), rate: numberValue(rateV),
    artwork: artV, bundle: textValue(bundleV),
  };
}

function mediaElapsed(now) {
  if (!media.baseAt) return 0;
  let e = media.baseElapsed + (now - media.baseAt) * media.rate;
  if (media.duration > 0) e = clamp(e, 0, media.duration);
  return Math.max(0, e);
}

function sampleMedia(now) {
  if (!pref("media")) { media.active = false; return; }
  const mc = getMediaController();
  if (!mc) { media.active = false; return; }
  let playing = bool(call(mc, "isPlaying", [], false), false);
  const info = mediaInfo(mc);
  const ex = extractMedia(info);
  const app = call(mc, "nowPlayingApplication", [], null);
  let appName = textValue(call(app, "displayName", [], ""));
  let bundle = textValue(call(app, "bundleIdentifier", [], ""));
  if (!bundle && ex.bundle) bundle = ex.bundle;
  if (!appName && bundle) appName = friendlyBundleName(bundle);
  const hasTrack = !!ex.title || !!ex.artist || bool(call(mc, "hasTrack", [], false), false) || playing;
  if (!hasTrack) {
    media.active = false;
    media.playing = false;
    media.trackKey = "";
    return;
  }
  if (!media.keysLogged && info) {
    media.keysLogged = true;
    let keys = "";
    try { keys = Object.keys(info).join(","); } catch (e) {}
    log("HI: nowplaying keys=" + keys);
    log("HI: nowplaying title=\"" + ex.title + "\" artist=\"" + ex.artist + "\" duration=" + ex.duration + " elapsed=" + ex.elapsed + " bundle=" + bundle + " app=" + appName);
  }
  const title = ex.title || appName || friendlyBundleName(bundle) || "Now Playing";
  const artist = ex.artist || (ex.title ? appName : "");
  const key = title + "\u0001" + artist + "\u0001" + ex.album + "\u0001" + appName + "\u0001" + bundle;
  const changed = key !== media.trackKey;
  if (changed) {
    media.trackKey = key;
    media.title = title;
    media.artist = artist;
    media.album = ex.album;
    media.appName = appName;
    media.bundle = bundle;
    media.artKey = title + "\u0001" + artist + "\u0001" + ex.album;
    media.artImage = null;
    media.artTried = "";
    media.baseElapsed = isFinite(ex.elapsed) ? ex.elapsed : 0;
    media.baseAt = now;
    media.rate = playing ? (isFinite(ex.rate) && ex.rate > 0 ? ex.rate : 1) : 0;
    media.duration = isFinite(ex.duration) ? ex.duration : 0;
  } else {
    // Keep the clock honest when the reported elapsed value jumps (seek, track scrub, pause).
    const pred = mediaElapsed(now);
    if (isFinite(ex.elapsed) && Math.abs(ex.elapsed - pred) > 2.0) {
      media.baseElapsed = ex.elapsed;
      media.baseAt = now;
    }
    const wantRate = playing ? (isFinite(ex.rate) && ex.rate > 0 ? ex.rate : 1) : 0;
    if (wantRate !== media.rate) {
      media.baseElapsed = mediaElapsed(now);
      media.baseAt = now;
      media.rate = wantRate;
    }
    if (isFinite(ex.duration) && ex.duration > 0) media.duration = ex.duration;
    if (appName) media.appName = appName;
  }
  if (ex.artwork && media.artTried !== media.artKey) {
    media.artTried = media.artKey;
    try {
      const img = call(K("UIImage"), "imageWithData:", [ex.artwork], null);
      if (img) media.artImage = img;
    } catch (e) {}
  }
  if (playing) media.holdUntil = now + 8.0;
  media.playing = playing;
  media.active = playing || now < media.holdUntil || (expandedByUser && currentType === "media");
}

function mediaToggle() {
  const mc = getMediaController();
  if (mc) {
    const ok = call(mc, "togglePlayPauseForEventSource:", [0], null);
    if (ok === null) {
      if (media.playing) call(mc, "pauseForEventSource:", [0], null);
      else call(mc, "playForEventSource:", [0], null);
    }
  }
  media.holdUntil = nowSec() + 3;
  scheduleSoon(150);
}
function mediaNext() {
  const mc = getMediaController();
  if (mc) call(mc, "changeTrack:eventSource:", [1, 0], null);
  scheduleSoon(200);
}
function mediaPrev() {
  const mc = getMediaController();
  if (mc) call(mc, "changeTrack:eventSource:", [-1, 0], null);
  scheduleSoon(200);
}

function mediaToggleShuffle() {
  const mc = getMediaController();
  if (mc) call(mc, "toggleShuffleForEventSource:", [0], null);
  media.shuffleOn = !media.shuffleOn;
  haptic(0);
  if (refs.shuffleIcon) call(refs.shuffleIcon, "setTintColor:", [media.shuffleOn ? mediaAccentColor() : white(0.85)], null);
}
function mediaToggleRepeat() {
  const mc = getMediaController();
  if (mc) call(mc, "toggleRepeatForEventSource:", [0], null);
  media.repeatOn = !media.repeatOn;
  haptic(0);
  if (refs.repeatIcon) call(refs.repeatIcon, "setTintColor:", [media.repeatOn ? mediaAccentColor() : white(0.85)], null);
}

// ---- battery / charging ----
const battery = { state: 0, level: 0, enabled: false, wasPlugged: false, showUntil: 0 };

function sampleBattery() {
  let dev = call(K("UIDevice"), "currentDevice", [], null);
  if (!dev) { battery.state = 0; return; }
  if (!battery.enabled) {
    call(dev, "setBatteryMonitoringEnabled:", [true], null);
    battery.enabled = true;
  }
  battery.state = num(call(dev, "batteryState", [], 0), 0);
  let lvl = num(call(dev, "batteryLevel", [], 0), 0);
  if (!(lvl >= 0 && lvl <= 1)) lvl = 0;
  battery.level = lvl;
  const plugged = battery.state === 2 || battery.state === 3;
  if (plugged && !battery.wasPlugged) battery.showUntil = nowSec() + 2.8;
  if (!plugged) battery.showUntil = 0;
  battery.wasPlugged = plugged;
}

function batterySymbol() {
  const p = Math.round(battery.level * 100);
  if (battery.state === 2 || battery.state === 3) {
    if (p >= 95) return "battery.100.bolt";
    if (p >= 60) return "battery.75";
    if (p >= 35) return "battery.50";
    if (p >= 10) return "battery.25";
    return "battery.0";
  }
  if (p >= 95) return "battery.100";
  if (p >= 60) return "battery.75";
  if (p >= 35) return "battery.50";
  if (p >= 10) return "battery.25";
  return "battery.0";
}

// ---- volume ----
const volume = { value: -1, lastSeen: -1, until: 0, hasShown: false };
let volumeController = null;
let volumeControllerLookedUp = false;

function getVolumeController() {
  if (volumeController) return volumeController;
  if (volumeControllerLookedUp) return null;
  volumeControllerLookedUp = true;
  const app = sbApp();
  if (app) volumeController = call(app, "volumeControl", [], null);
  if (!volumeController) {
    const C = K("SBVolumeControl");
    if (C) volumeController = call(C, "sharedInstance", [], null);
  }
  return volumeController;
}

function currentVolume() {
  const vc = getVolumeController();
  let v = call(vc, "_effectiveVolume", [], NaN);
  if (!isFinite(v)) v = call(vc, "volume", [], NaN);
  if (!isFinite(v)) {
    const session = call(K("AVAudioSession"), "sharedInstance", [], null);
    v = call(session, "outputVolume", [], NaN);
  }
  if (!isFinite(v)) return NaN;
  if (v > 1.5) v = v / 100;
  return clamp(v, 0, 1);
}

function showVolume(value) {
  if (!pref("volume")) return;
  value = clamp(num(value, 0), 0, 1);
  const now = nowSec();
  volume.value = value;
  volume.lastSeen = value;
  volume.until = now + 1.5;
  volume.hasShown = true;
  scheduleSoon(10);
}

function onVolumeHUD(self, orig, value) {
  if (active && pref("volume")) {
    try { showVolume(num(value, 0)); } catch (e) {}
    if (pref("replaceHUD")) return true;    // suppress the stock volume HUD
  }
  orig();
  return undefined;
}

// ---- screen recording indicator ----
const recording = { active: false, since: 0, manager: null };

function sampleRecording(now) {
  if (!pref("recording")) { recording.active = false; return; }
  let rm = recording.manager;
  if (!rm) {
    const scene = activeScene();
    if (scene) {
      rm = call(scene, "recordingIndicatorManager", [], null);
      if (!rm) {
        const ctx = call(scene, "context", [], null);
        if (ctx) rm = call(ctx, "recordingIndicatorManager", [], null);
      }
      recording.manager = rm;
    }
  }
  let visible = false;
  if (rm) {
    visible = bool(call(rm, "isIndicatorVisible", [], null), null);
    if (visible === null) visible = bool(call(rm, "indicatorVisible", [], false), false);
  }
  if (visible) {
    if (!recording.active) recording.since = now;
    recording.active = true;
  } else {
    recording.active = false;
  }
}

// ---- Clock timer (MobileTimer framework, if loaded in SpringBoard) ----
const timerState = { active: false, remaining: 0, duration: 0, polledAt: 0, title: "Timer", firing: false, manager: null, lookedUp: false };

function sampleTimer(now) {
  if (!pref("activities") || !pref("clockTimer")) { timerState.active = false; return; }
  const Mgr = K("MTTimerManager");
  if (!Mgr) { timerState.active = false; return; }
  if (!timerState.lookedUp) {
    timerState.lookedUp = true;
    try {
      timerState.manager = call(Mgr, "new", [], null) || call(call(Mgr, "alloc", [], null), "init", [], null);
    } catch (e) { timerState.manager = null; }
  }
  const mgr = timerState.manager;
  if (!mgr) { timerState.active = false; return; }
  let timer = null;
  try {
    timer = call(mgr, "currentTimer", [], null);
    if (!timer) timer = call(mgr, "getCurrentTimerSync", [], null);
    if (!timer) {
      const list = call(mgr, "timersSync", [], null);
      if (Array.isArray(list)) {
        const MT = K("MTTimer");
        for (const item of list) {
          if (MT && call(MT, "isActiveTimer:", [item], false)) { timer = item; break; }
          if (num(call(item, "remainingTime", [], 0), 0) > 0) { timer = item; break; }
        }
      }
    }
  } catch (e) { timer = null; }
  if (!timer) { timerState.active = false; return; }
  let isActive = false;
  const MT = K("MTTimer");
  if (MT) isActive = bool(call(MT, "isActiveTimer:", [timer], false), false);
  const remaining = num(call(timer, "remainingTime", [], 0), 0);
  if (remaining > 0) isActive = true;
  if (!isActive) { timerState.active = false; return; }
  timerState.active = true;
  timerState.remaining = remaining;
  timerState.duration = num(call(timer, "duration", [], 0), 0);
  timerState.polledAt = now;
  timerState.firing = bool(call(timer, "isFiring", [], false), false);
  const title = textValue(call(timer, "displayTitle", [], ""));
  timerState.title = title || "Timer";
}

function timerRemaining(now) {
  if (!timerState.active) return 0;
  let r = timerState.remaining - (now - timerState.polledAt);
  if (r < 0) r = 0;
  return r;
}

// ---- Live Activities (ActivityKit items) ----
const generic = { active: false, primary: null, items: [] };

function activitySymbol(bundle, name) {
  const s = ((bundle || "") + " " + (name || "")).toLowerCase();
  if (/timer|clock|mobiletimer/.test(s)) return "timer";
  if (/phone|call|facetime|incall|voip|conversation/.test(s)) return "phone.fill";
  if (/music|spotify|podcast|youtube|media|video|player|tv/.test(s)) return "music.note";
  if (/map|navigation|direction|uber|lyft/.test(s)) return "location.fill";
  if (/fitness|workout|health|run/.test(s)) return "figure.run";
  if (/hotspot|wifi|network/.test(s)) return "personalhotspot";
  if (/airdrop|share/.test(s)) return "airdrop";
  if (/delivery|order|coffee|food|shop|bag/.test(s)) return "bag.fill";
  if (/recording|screen/.test(s)) return "record.circle";
  if (/weather/.test(s)) return "cloud.sun.fill";
  return "app.badge.fill";
}

function normaliseActivityList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (raw.__h) {
    const objs = call(raw, "allObjects", [], null);
    if (Array.isArray(objs)) return objs;
    const one = call(raw, "anyObject", [], null);
    return one ? [one] : [];
  }
  if (typeof raw === "object") {
    const out = [];
    for (const k of Object.keys(raw)) if (raw[k]) out.push(raw[k]);
    return out;
  }
  return [];
}

function activityManager() {
  const app = sbApp();
  if (!app) return null;
  let am = call(app, "valueForKey:", ["_activityManager"], null);
  if (!am) am = call(app, "valueForKey:", ["activityManager"], null);
  if (!am) am = call(app, "activityManager", [], null);
  return am;
}

function sampleActivities() {
  if (!pref("activities")) { generic.active = false; generic.primary = null; generic.items = []; return; }
  const am = activityManager();
  if (!am) { generic.active = false; generic.primary = null; generic.items = []; return; }
  let raw = null;
  try { raw = call(am, "activities", [], null); } catch (e) { raw = null; }
  const list = normaliseActivityList(raw);
  const items = [];
  for (const item of list) {
    try {
      const ident = textValue(call(item, "identifier", [], ""));
      const desc = call(item, "descriptor", [], null);
      if (!desc) continue;
      const bundle = textValue(call(desc, "platterTargetBundleIdentifier", [], ""));
      let appName = textValue(call(desc, "localizedAppName", [], ""));
      if (!appName && bundle) appName = friendlyBundleName(bundle);
      if (!bundle && !appName) continue;
      const mediaLike = /(music|spotify|youtube|podcast|media|soundcloud|tiktok|netflix|tv|player)/i.test(bundle + " " + appName);
      if (mediaLike) continue;      // the Now Playing card handles music/media apps
      const important = bool(call(desc, "isImportant", [], false), false);
      const score = num(call(item, "relevanceScore", [], 0), 0);
      const key = (ident || "") + "|" + (bundle || "") + "|" + appName;
      items.push({
        id: ident, bundle, appName: appName || "Live Activity", important, score, key,
        symbol: activitySymbol(bundle, appName),
        title: appName || "Live Activity",
        subtitle: "Live Activity",
      });
    } catch (e) {}
  }
  items.sort((a, b) => (b.important ? 1000 : 0) + b.score - ((a.important ? 1000 : 0) + a.score));
  generic.items = items;
  generic.primary = items.length ? items[0] : null;
  generic.active = !!generic.primary;
}

// ---- Notification banners (from DynamicIslandTweak) ----
const notification = { active: false, title: "", message: "", icon: null, bundle: "", until: 0, hideAt: 0, token: 0 };

function notifDuration() {
  return clamp(num(pref("notifDuration"), 4), 1.5, 20);
}

function isBannerViewController(vc) {
  let v = call(vc, "view", [], null);
  v = v ? call(v, "superview", [], null) : null;
  for (let i = 0; v && i < 12; i++) {
    let n = "";
    try { n = String(call(v, "class", [], null)); } catch (e) {}
    if (/Banner/i.test(n)) return true;
    if (/NotificationList|CoverSheet|LockScreen/i.test(n)) return false;
    v = call(v, "superview", [], null);
  }
  let p = call(vc, "parentViewController", [], null);
  for (let i = 0; p && i < 8; i++) {
    let n = "";
    try { n = String(call(p, "class", [], null)); } catch (e) {}
    if (/Banner/i.test(n)) return true;
    if (/NotificationList|CoverSheet|LockScreen/i.test(n)) return false;
    p = call(p, "parentViewController", [], null);
  }
  return false;
}

function showNotificationFromVC(vc) {
  if (!pref("notifications") || !isBannerViewController(vc)) return;
  const req = call(vc, "notificationRequest", [], null);
  if (!req) return;
  let title = "", message = "", icon = null;
  const bundle = textValue(call(req, "sectionIdentifier", [], ""));
  const content = call(req, "content", [], null);
  if (content) {
    title = textValue(call(content, "title", [], ""));
    message = textValue(call(content, "message", [], ""));
    if (!message) message = textValue(call(content, "header", [], ""));
    icon = call(content, "icon", [], null);
  }
  if (!title && !message) title = "Notification";
  if (!icon) icon = appIconForBundle(bundle);
  const now = nowSec();
  notification.active = true;
  notification.title = title;
  notification.message = message;
  notification.icon = icon;
  notification.bundle = bundle;
  notification.until = now + notifDuration();
  notification.hideAt = 0;
  notification.token++;
  // Hide only the banner view controller's view, as DynamicIslandTweak does.
  try {
    const v = call(vc, "view", [], null);
    if (v) { call(v, "setHidden:", [true], null); call(v, "setAlpha:", [0], null); }
  } catch (e) {}
  currentSignature = "";
  expandedByUser = false;
  scheduleSoon(0);
}

function onNotifWillAppear(self, orig, animated) {
  orig();
  if (active) { try { showNotificationFromVC(self); } catch (e) {} }
  return undefined;
}

function onNotifWillDisappear(self, orig, animated) {
  orig();
  if (active && pref("notifications")) {
    try {
      if (notification.active && isBannerViewController(self)) {
        notification.hideAt = nowSec() + 0.3;
        scheduleSoon(0);
      }
    } catch (e) {}
  }
  return undefined;
}

let notifHooksInstalled = false;
function installNotificationHooks() {
  if (notifHooksInstalled) return;
  const NC = K("NCNotificationShortLookViewController");
  if (!NC) return;
  notifHooksInstalled = true;
  try { if (hook("NCNotificationShortLookViewController", "viewWillAppear:", onNotifWillAppear)) hooked++; } catch (e) {}
  try { if (hook("NCNotificationShortLookViewController", "viewWillDisappear:", onNotifWillDisappear)) hooked++; } catch (e) {}
  log("HI: notification hooks installed");
}

// ---------------------------------------------------------------------------
// Window and views
// ---------------------------------------------------------------------------
let ui = null;
let currentType = null;
let currentSignature = "";
let currentAct = null;
let expandedByUser = false;
let lastRect = null;
let lastRadius = 0;
let hitTargets = [];
let refs = {};
let idleVisibleUntil = 0;
let lastRenderAt = 0;
let cachedGeo = null;
let pendingSwap = null;
let windowVisible = false;
let firstShownLogged = false;
let sceneTries = 0;
let sceneMissingLogged = false;

function makeColorWhite(alpha) { return white(alpha); }

function createUI() {
  if (ui && ui.win && ui.scene) return true;
  const scene = activeScene();
  if (!scene) return false;
  const C = K("UIWindow");
  if (!C) return false;
  let win = call(C, "alloc", [], null);
  if (!win) return false;
  const made = call(win, "initWithWindowScene:", [scene], win);
  if (made) win = made;
  // A root view controller makes UIKit turn the content with the interface and gives us a coordinate
  // space whose bounds are the landscape screen in landscape (NetHUD does the same).
  const VCC = K("UIViewController");
  let vc = call(VCC, "alloc", [], null);
  if (vc) vc = call(vc, "init", [], vc);
  const rootView = vc ? call(vc, "view", [], null) : null;
  const containerC = K("UIView");
  let container = call(containerC, "alloc", [], null);
  container = call(container, "initWithFrame:", [[0, 0, 10, 10]], container);
  let content = call(containerC, "alloc", [], null);
  content = call(content, "initWithFrame:", [[0, 0, 10, 10]], content);
  call(content, "setBackgroundColor:", [clearColor()], null);
  call(content, "setUserInteractionEnabled:", [false], null);
  call(container, "addSubview:", [content], null);
  if (rootView) {
    call(rootView, "setBackgroundColor:", [clearColor()], null);
    call(rootView, "setUserInteractionEnabled:", [false], null);
    call(win, "setRootViewController:", [vc], null);
  }
  call(win, "setWindowLevel:", [100000000.0], null);
  call(win, "setBackgroundColor:", [clearColor()], null);
  call(win, "setOpaque:", [false], null);
  call(win, "setTag:", [TAG], null);
  // The window is full-screen and interactive; a hitTest hook passes touches outside the island
  // through to the windows/apps below, like Syzygy/DIWindow do on jailbroken devices.
  call(win, "setUserInteractionEnabled:", [true], null);
  call(win, "setHidden:", [true], null);
  call(container, "setUserInteractionEnabled:", [false], null);
  call(container, "setHidden:", [true], null);
  call(container, "setBackgroundColor:", [black(1)], null);
  call(container, "setClipsToBounds:", [true], null);
  const cl = call(container, "layer", [], null);
  if (cl) {
    call(cl, "setCornerCurve:", ["continuous"], null);
    call(cl, "setBorderWidth:", [0.5], null);
    const bc = call(K("UIColor"), "colorWithWhite:alpha:", [1, 0.08], null);
    if (bc) call(cl, "setBorderColor:", [bc], null);
  }
  const screen = call(K("UIScreen"), "mainScreen", [], null);
  const sb = call(screen, "bounds", [], null);
  if (Array.isArray(sb) && sb.length >= 4) call(win, "setFrame:", [sb], null);
  else call(win, "setFrame:", [[0, 0, num(device.width, 1024), num(device.height, 768)]], null);
  if (rootView) call(rootView, "addSubview:", [container], null);
  else call(win, "addSubview:", [container], null);
  call(win, "layoutIfNeeded", [], null);
  ui = { win, container, content, rootView, vc, scene };
  log("HI: window created sceneRole=" + (cachedSceneRole || "?") + " root=" + (rootView ? "yes" : "no"));
  return true;
}

function ensureWindow() {
  if (ui && ui.win) return true;
  if (!createUI()) {
    sceneTries++;
    if (!sceneMissingLogged && sceneTries > 8) {
      sceneMissingLogged = true;
      log("Horizontal Island: waiting for a SpringBoard window scene");
    }
    return false;
  }
  return true;
}

function clearIslandVisual() {
  pendingSwap = null;
  windowVisible = false;
  if (ui && ui.container) call(ui.container, "setHidden:", [true], null);
  currentAct = null;
  currentType = null;
  currentSignature = "";
  expandedByUser = false;
  lastRect = null;
  hitTargets = [];
  refs = {};
  touchState = null;
}

function hideIsland() {
  clearIslandVisual();
  if (ui && ui.win) call(ui.win, "setHidden:", [true], null);
}

// -- view factories --
function makeLabel(text, size, weight, color, align, mono, lines, breakMode) {
  const C = K("UILabel");
  let v = call(C, "alloc", [], null);
  v = call(v, "init", [], v);
  call(v, "setText:", [text == null ? "" : String(text)], null);
  const fsize = size * currentScale();
  let font = null;
  if (mono) font = call(K("UIFont"), "monospacedDigitSystemFontOfSize:weight:", [fsize, weight || 0], null);
  if (!font) font = call(K("UIFont"), "systemFontOfSize:weight:", [fsize, weight || 0], null);
  if (!font) font = call(K("UIFont"), "systemFontOfSize:", [fsize], null);
  if (font) call(v, "setFont:", [font], null);
  call(v, "setTextColor:", [color || white(1)], null);
  call(v, "setTextAlignment:", [align === undefined ? 0 : align], null);
  call(v, "setNumberOfLines:", [lines === undefined ? 1 : lines], null);
  if (breakMode !== undefined) call(v, "setLineBreakMode:", [breakMode], null);
  call(v, "setBackgroundColor:", [clearColor()], null);
  call(v, "setUserInteractionEnabled:", [false], null);
  return v;
}

function addLabel(x, y, w, h, text, size, weight, alpha, align, mono, lines, breakMode) {
  const v = makeLabel(text, size, weight, alpha !== undefined && alpha > 0.75 ? white(alpha) : primaryColor(), align, mono, lines, breakMode);
  call(v, "setFrame:", [[x, y, w, h]], null);
  call(ui.content || ui.container, "addSubview:", [v], null);
  return v;
}

function addLabelColor(x, y, w, h, text, size, weight, color, align, mono, lines, breakMode) {
  const v = makeLabel(text, size, weight, color, align, mono, lines, breakMode);
  call(v, "setFrame:", [[x, y, w, h]], null);
  call(ui.content || ui.container, "addSubview:", [v], null);
  return v;
}

function addImage(x, y, w, h, symbols, alpha) {
  const iv = call(call(K("UIImageView"), "alloc", [], null), "initWithFrame:", [[x, y, w, h]], null);
  if (!iv) return null;
  const img = symbolImage(symbols);
  if (img) call(iv, "setImage:", [img], null);
  call(iv, "setContentMode:", [1], null);       // aspect fit
  call(iv, "setTintColor:", [white(alpha === undefined ? 1 : alpha)], null);
  call(iv, "setUserInteractionEnabled:", [false], null);
  call(ui.content || ui.container, "addSubview:", [iv], null);
  return iv;
}

function symbolImage(symbols) {
  const names = Array.isArray(symbols) ? symbols : [symbols];
  const C = K("UIImage");
  for (const s of names) {
    const img = call(C, "systemImageNamed:", [s], null);
    if (img) return img;
  }
  return null;
}

function addView(x, y, w, h, color) {
  let v = call(K("UIView"), "alloc", [], null);
  v = call(v, "initWithFrame:", [[x, y, w, h]], v);
  call(v, "setBackgroundColor:", [color], null);
  call(v, "setUserInteractionEnabled:", [false], null);
  call(ui.content || ui.container, "addSubview:", [v], null);
  return v;
}

function addImageData(x, y, w, h, image, radius) {
  let iv = call(K("UIImageView"), "alloc", [], null);
  iv = call(iv, "initWithFrame:", [[x, y, w, h]], iv);
  call(iv, "setImage:", [image], null);
  call(iv, "setContentMode:", [2], null);        // aspect fill
  call(iv, "setClipsToBounds:", [true], null);
  const layer = call(iv, "layer", [], null);
  if (layer) call(layer, "setCornerRadius:", [radius], null);
  call(iv, "setUserInteractionEnabled:", [false], null);
  call(ui.content || ui.container, "addSubview:", [iv], null);
  return iv;
}

function roundView(v, radius) {
  call(v, "setClipsToBounds:", [true], null);
  const layer = call(v, "layer", [], null);
  if (layer) call(layer, "setCornerRadius:", [radius], null);
}

function addHit(x, y, w, h, fn) {
  hitTargets.push({ x, y, w, h, fn });
}

function clearContent() {
  const host = ui.content || ui.container;
  const subs = call(host, "subviews", [], null);
  if (Array.isArray(subs)) for (const s of subs) call(s, "removeFromSuperview", [], null);
  hitTargets = [];
  refs = {};
}

function currentScale() {
  return clamp(num(pref("scale"), 100) / 100, 0.7, 1.5);
}
function topOffset() {
  return clamp(num(pref("top"), 8), 0, 60);
}

// ---------------------------------------------------------------------------
// Activity selection
// ---------------------------------------------------------------------------
function pickActivity(now) {
  if (volume.hasShown && volume.until > now && pref("volume")) return { type: "volume" };
  if (notification.active && pref("notifications")) return { type: "notification" };
  if (media.active && pref("media")) return { type: "media" };
  if (recording.active && pref("recording")) return { type: "recording" };
  if (timerState.active) return { type: "timer" };
  if (generic.active && generic.primary && pref("activities")) return { type: "generic", item: generic.primary };
  if (pref("charging") && (battery.state === 2 || battery.state === 3) &&
      (now < battery.showUntil || (expandedByUser && currentType === "charging"))) return { type: "charging" };
  if (now < idleVisibleUntil && pref("showOnTouch")) return { type: "idle" };
  return null;
}

function supportsExpand(type) {
  return type === "media" || type === "timer" || type === "generic" || type === "recording" ||
         type === "charging" || type === "notification";
}

function activitySignature(act, expanded) {
  if (!act) return "none";
  let s = act.type + "|" + (expanded ? "1" : "0");
  if (act.type === "media") {
    s += "|" + media.title + "|" + media.artist + "|" + media.album + "|" + media.appName + "|" + media.bundle + "|" +
         (media.duration > 0 ? "dur" : "nodur") + "|" + (media.artImage ? "art" : "noart");
  } else if (act.type === "notification") {
    s += "|" + notification.title + "|" + notification.message + "|" + notification.bundle + "|" + (notification.icon ? "icon" : "noicon");
  } else if (act.type === "timer") {
    s += "|" + timerState.title + "|" + (timerState.firing ? "f" : "r");
  } else if (act.type === "generic" && act.item) {
    s += "|" + act.item.key + "|" + act.item.symbol;
  }
  return s;
}

function sizeFor(act, expanded, S) {
  if (!act) return [0, 0];
  if (expanded) {
    switch (act.type) {
      case "media": return [Math.round(360 * S), Math.round((media.duration > 0 ? 160 : 132) * S)];
      case "timer": return [Math.round(320 * S), Math.round(116 * S)];
      case "generic": return [Math.round(320 * S), Math.round(116 * S)];
      case "recording": return [Math.round(280 * S), Math.round(100 * S)];
      case "charging": return [Math.round(280 * S), Math.round(116 * S)];
      case "notification": return [Math.round(370 * S), Math.round(100 * S)];
    }
  }
  switch (act.type) {
    case "idle": return [Math.round(126 * S), Math.round(BASE_HEIGHT * S)];
    case "media": return [Math.round(226 * S), Math.round(BASE_HEIGHT * S)];
    case "timer": return [Math.round(152 * S), Math.round(BASE_HEIGHT * S)];
    case "generic": return [Math.round(196 * S), Math.round(BASE_HEIGHT * S)];
    case "recording": return [Math.round(132 * S), Math.round(BASE_HEIGHT * S)];
    case "charging": return [Math.round(128 * S), Math.round(BASE_HEIGHT * S)];
    case "volume": return [Math.round(230 * S), Math.round(BASE_HEIGHT * S)];
    case "notification": return [Math.round(340 * S), Math.round(44 * S)];
    default: return [Math.round(126 * S), Math.round(BASE_HEIGHT * S)];
  }
}

// ---------------------------------------------------------------------------
// Content builders (layout constants/design ported from Syzygy & DynamicIslandTweak)
// ---------------------------------------------------------------------------
function addWaveBars(x, centerY, barW, gap, count, minH, maxH, color) {
  refs.wave = [];
  for (let i = 0; i < count; i++) {
    const bar = addView(x + i * (barW + gap), centerY - minH / 2, barW, minH, color);
    roundView(bar, barW / 2);
    refs.wave.push({ view: bar, x: x + i * (barW + gap), w: barW, centerY: centerY, minH: minH, maxH: maxH, i: i, phase: i * 1.73 });
  }
}

function addMarquee(x, y, w, h, text, size, weight, color) {
  const cont = addView(x, y, w, h, clearColor());
  call(cont, "setClipsToBounds:", [true], null);
  call(cont, "setUserInteractionEnabled:", [false], null);
  const l1 = makeLabel(text, size, weight, color, 0, false, 1);
  call(cont, "addSubview:", [l1]);
  const m = call(l1, "sizeThatFits:", [[4000, h]], null);
  let tw = Array.isArray(m) ? num(m[0], 0) : 0;
  if (!(tw > 0)) tw = Math.max(1, text.length * size * 0.62 * currentScale());
  const lh = Math.round(size * 1.4 * currentScale());
  call(l1, "setFrame:", [[0, (h - lh) / 2, tw, lh]], null);
  let l2 = null;
  if (tw > w + 1) {
    l2 = makeLabel(text, size, weight, color, 0, false, 1);
    call(cont, "addSubview:", [l2]);
    call(l2, "setFrame:", [[0, (h - lh) / 2, tw, lh]], null);
  }
  const S = currentScale();
  refs.marquee = { cont: cont, l1: l1, l2: l2, width: w, textW: tw, lh: lh, offset: 0, last: nowSec(), gap: 28 * S, speed: 25 * S };
  return cont;
}

function updateMarquee(now) {
  const m = refs.marquee;
  if (!m || !m.l1) return;
  if (m.textW <= m.width + 1) return;
  const dt = clamp(now - m.last, 0, 0.2);
  m.last = now;
  m.offset += dt * m.speed;
  const cycle = m.textW + m.gap;
  const pos = -(m.offset % cycle);
  const y = (call(refs.marquee.cont, "frame", [], [0, 0, 0, 0])[3] - m.lh) / 2;
  call(m.l1, "setFrame:", [[pos, y, m.textW, m.lh]], null);
  if (m.l2) call(m.l2, "setFrame:", [[pos + cycle, y, m.textW, m.lh]], null);
}

function addMediaArtwork(x, y, size, radius) {
  // A wrapper carries the shadow/glow like Atoll's MinimalisticAlbumArtView; the image is clipped inside.
  const wrap = addView(x, y, size, size, clearColor());
  call(wrap, "setClipsToBounds:", [false], null);
  const wl = call(wrap, "layer", [], null);
  if (wl) {
    call(wl, "setCornerRadius:", [radius], null);
    call(wl, "setShadowColor:", [black(1)], null);
    call(wl, "setShadowOpacity:", [0.45], null);
    call(wl, "setShadowOffset:", [[0, 3]], null);
    call(wl, "setShadowRadius:", [8], null);
  }
  const inner = call(K("UIView"), "alloc", [], null);
  let iv = call(inner, "initWithFrame:", [[0, 0, size, size]], inner);
  call(wrap, "addSubview:", [iv], null);
  call(iv, "setClipsToBounds:", [true], null);
  call(iv, "setBackgroundColor:", [rgb(0.11, 0.11, 0.13)], null);
  const il = call(iv, "layer", [], null);
  if (il) { call(il, "setCornerRadius:", [radius], null); call(il, "setCornerCurve:", ["continuous"], null); }
  let imgView = null;
  const img = media.artImage || appIconForBundle(media.bundle);
  if (img) {
    imgView = call(K("UIImageView"), "alloc", [], null);
    imgView = call(imgView, "initWithFrame:", [[0, 0, size, size]], imgView);
    call(imgView, "setImage:", [img], null);
    call(imgView, "setContentMode:", [2], null);
    call(imgView, "setClipsToBounds:", [true], null);
    call(iv, "addSubview:", [imgView], null);
  } else {
    imgView = call(K("UIImageView"), "alloc", [], null);
    imgView = call(imgView, "initWithFrame:", [[size * 0.25, size * 0.25, size * 0.5, size * 0.5]], imgView);
    const sym = symbolImage(["music.note"]);
    if (sym) call(imgView, "setImage:", [sym], null);
    call(imgView, "setContentMode:", [1], null);
    call(imgView, "setTintColor:", [white(0.65)], null);
    call(iv, "addSubview:", [imgView], null);
  }
}

function addIconImage(x, y, size, radius, image, bundle, symbols) {
  let img = image || appIconForBundle(bundle);
  if (img) { addImageData(x, y, size, size, img, radius); return; }
  const ph = addView(x, y, size, size, white(0.14));
  roundView(ph, radius);
  addImage(x + size * 0.2, y + size * 0.2, size * 0.6, size * 0.6, symbols, 0.9);
}

function buildCompact(act, w, h, S) {
  if (act.type === "idle") return;

  if (act.type === "media") {
    const artS = 25 * S, ay = (h - artS) / 2;
    addMediaArtwork(7 * S, ay, artS, 6 * S);
    const blockW = 30 * S;
    const mx = 7 * S + artS + 6 * S;
    const mw = w - mx - blockW - 6 * S;
    const accent = mediaAccentColor();
    if (mw > 4) {
      addLabelColor(mx, 5 * S, mw, 15 * S, media.title || media.appName || "Now Playing", 12, 0.42, white(1), 0, false);
      addLabelColor(mx, 19 * S, mw, 13 * S, media.artist || media.appName || "", 10, 0.0, accent, 0, false);
    }
    const totalWave = 4 * 3 * S + 3 * 2 * S;
    const waveX = w - 7 * S - blockW + (blockW - totalWave) / 2;
    addWaveBars(waveX, h / 2, 3 * S, 2 * S, 4, 6 * S, 16 * S, accent);
    return;
  }

  if (act.type === "timer") {
    addImage(12 * S, (h - 19 * S) / 2, 19 * S, 19 * S, ["timer"], 0.95);
    refs.timeLabel = addLabelColor(37 * S, 0, w - 46 * S, h, formatTime(timerRemaining(nowSec())), 15, 0.45, white(1), 0, true);
    return;
  }

  if (act.type === "generic" && act.item) {
    const iy = (h - 24 * S) / 2;
    addIconImage(7 * S, iy, 24 * S, 6 * S, null, act.item.bundle, [act.item.symbol, "app.badge.fill"]);
    addLabelColor(37 * S, 0, w - 45 * S, h, act.item.title, 13.5, 0.45, primaryColor(), 0, false);
    return;
  }

  if (act.type === "recording") {
    const dot = 8 * S;
    const d = addView(14 * S, (h - dot) / 2, dot, dot, dangerColor());
    roundView(d, dot / 2);
    refs.pulseView = d;
    refs.timeLabel = addLabelColor(30 * S, 0, w - 38 * S, h, formatTime(nowSec() - (recording.since || nowSec())), 14, 0.45, white(1), 0, true);
    return;
  }

  if (act.type === "charging") {
    const pct = Math.round(battery.level * 100) + "%";
    refs.chargeIcon = addImage(w / 2 - 32 * S, (h - 14 * S) / 2, 15 * S, 14 * S, ["bolt.fill"], 1);
    if (refs.chargeIcon) call(refs.chargeIcon, "setTintColor:", [chargingColor()], null);
    refs.chargeLabel = addLabelColor(w / 2 - 13 * S, 0, 54 * S, h, pct, 13.5, 0.5, chargingColor(), 0, true);
    return;
  }

  if (act.type === "volume") {
    const v = volume.value < 0 ? 0 : volume.value;
    const sym = v <= 0.001 ? ["speaker.slash.fill"] : v < 0.34 ? ["speaker.fill"] : v < 0.67 ? ["speaker.wave.1.fill"] : v < 0.95 ? ["speaker.wave.2.fill"] : ["speaker.wave.3.fill"];
    refs.volIcon = addImage(14 * S, (h - 18 * S) / 2, 20 * S, 18 * S, sym, 1);
    const bx = 42 * S, bw = w - 42 * S - 62 * S, bh = 4 * S, by = (h - bh) / 2;
    addView(bx, by, bw, bh, white(0.22));
    refs.volWidth = bw;
    refs.volFill = addView(bx, by, Math.max(1, bw * v), bh, white(0.95));
    roundView(refs.volFill, bh / 2);
    refs.volBarX = bx;
    refs.volLabel = addLabelColor(w - 56 * S, 0, 44 * S, h, Math.round(v * 100) + "%", 12, 0.45, white(1), 2, true);
    return;
  }

  if (act.type === "notification") {
    const iconS = 28 * S, iy = (h - iconS) / 2;
    addIconImage(10 * S, iy, iconS, 6 * S, notification.icon, notification.bundle, ["bell.fill", "app.badge.fill"]);
    const tx = 10 * S + iconS + 8 * S;
    const tw = w - tx - 12 * S;
    const titleH = 17 * S, msgH = 15 * S, gap = 1 * S;
    const startY = (h - (titleH + gap + msgH)) / 2;
    addLabelColor(tx, startY, tw, titleH, notification.title || "Notification", 13.5, 0.45, white(1), 0, false);
    addLabelColor(tx, startY + titleH + gap, tw, msgH, notification.message || "", 12, 0.0, secondaryColor(), 0, false);
    return;
  }
}

function buildExpanded(act, w, h, S) {
  if (act.type === "media") {
    // Atoll's MinimalisticMusicPlayerView "Dynamic Island" layout: 50pt album art + title/artist
    // + visualizer, compact progress row (elapsed / track / -remaining), and a 5-slot control row.
    const padX = 14 * S, padTop = 14 * S;
    const headerH = 50 * S;
    const artS = 50 * S;
    addMediaArtwork(padX, padTop, artS, 10 * S);
    const accent = mediaAccentColor();
    const blockW = 42 * S;
    const textX = padX + artS + 10 * S;
    const textW = w - textX - blockW - padX - 6 * S;
    addLabelColor(textX, padTop + 5 * S, textW, 22 * S, media.title || "Now Playing", 14, 0.42, white(1), 0, false);
    addLabelColor(textX, padTop + 27 * S, textW, 18 * S, media.artist || media.appName || "", 11.5, 0.2, accent, 0, false);
    const totalWave = 4 * 3 * S + 3 * 2 * S;
    const waveX = w - padX - blockW + (blockW - totalWave) / 2;
    addWaveBars(waveX, padTop + headerH / 2, 3 * S, 2 * S, 4, 6 * S, 18 * S, accent);

    let progressY = padTop + headerH;
    if (media.duration > 0) {
      const rowY = progressY + 7 * S, rowH = 14 * S;
      const labelW = 44 * S;
      refs.elapsedLabel = addLabelColor(padX, rowY, labelW, rowH, "0:00", 10.5, 0.35, secondaryColor(), 0, true);
      refs.durationLabel = addLabelColor(w - padX - labelW, rowY, labelW, rowH, "-0:00", 10.5, 0.35, secondaryColor(), 2, true);
      const barX = padX + labelW + 8 * S;
      const barW = w - barX - padX - labelW - 8 * S;
      const barH = 5 * S, barY = rowY + (rowH - barH) / 2;
      addView(barX, barY, barW, barH, white(0.18));
      refs.progressX = barX; refs.progressY = barY; refs.progressWidth = barW; refs.progressH = barH;
      refs.progressFill = addView(barX, barY, 1, barH, accent);
      roundView(refs.progressFill, barH / 2);
      progressY = rowY + rowH;
    } else {
      progressY = padTop + headerH - 2 * S;
    }
    const controlsY = progressY + 8 * S;
    const cy = controlsY + 27 * S;
    const cx = w / 2;
    const offsets = [-101 * S, -55 * S, 0, 55 * S, 101 * S];
    refs.shuffleIcon = addImage(cx + offsets[0] - 9 * S, cy - 9 * S, 18 * S, 18 * S, ["shuffle"], 0.85);
    if (refs.shuffleIcon && media.shuffleOn) call(refs.shuffleIcon, "setTintColor:", [accent], null);
    addImage(cx + offsets[1] - 11 * S, cy - 11 * S, 22 * S, 22 * S, ["backward.fill"], 0.95);
    refs.playIcon = addImage(cx - 14 * S, cy - 14 * S, 28 * S, 28 * S, [media.playing ? "pause.fill" : "play.fill"], 1);
    refs.playSymbol = media.playing ? "pause.fill" : "play.fill";
    addImage(cx + offsets[3] - 11 * S, cy - 11 * S, 22 * S, 22 * S, ["forward.fill"], 0.95);
    refs.repeatIcon = addImage(cx + offsets[4] - 9 * S, cy - 9 * S, 18 * S, 18 * S, ["repeat"], 0.85);
    if (refs.repeatIcon && media.repeatOn) call(refs.repeatIcon, "setTintColor:", [accent], null);
    const hitY = controlsY, hitH = 54 * S;
    addHit(cx + offsets[0] - 24 * S, hitY, 48 * S, hitH, () => mediaToggleShuffle());
    addHit(cx + offsets[1] - 26 * S, hitY, 52 * S, hitH, () => { haptic(0); mediaPrev(); });
    addHit(cx - 30 * S, hitY, 60 * S, hitH, () => { haptic(0); mediaToggle(); });
    addHit(cx + offsets[3] - 26 * S, hitY, 52 * S, hitH, () => { haptic(0); mediaNext(); });
    addHit(cx + offsets[4] - 24 * S, hitY, 48 * S, hitH, () => mediaToggleRepeat());
    return;
  }
  if (act.type === "timer") {
    addImage(20 * S, 20 * S, 28 * S, 28 * S, ["timer"], 0.95);
    addLabelColor(58 * S, 18 * S, w - 78 * S, 22 * S, timerState.title || "Timer", 15.5, 0.45, white(1), 0, false);
    addLabelColor(58 * S, 42 * S, w - 78 * S, 18 * S, timerState.firing ? "Timer Done" : "Timer", 12.5, 0.0, secondaryColor(), 0, false);
    refs.timeLabel = addLabelColor(18 * S, 60 * S, w - 36 * S, 44 * S, formatTime(timerRemaining(nowSec())), 34, 0.5, white(1), 1, true);
    return;
  }

  if (act.type === "generic" && act.item) {
    addIconImage(20 * S, 22 * S, 40 * S, 9 * S, null, act.item.bundle, [act.item.symbol, "app.badge.fill"]);
    addLabelColor(74 * S, 24 * S, w - 94 * S, 24 * S, act.item.title, 17, 0.45, white(1), 0, false);
    addLabelColor(74 * S, 50 * S, w - 94 * S, 18 * S, act.item.subtitle, 13, 0.0, secondaryColor(), 0, false);
    const line = addView(74 * S, 78 * S, w - 110 * S, 3 * S, white(0.16));
    roundView(line, 1.5 * S);
    return;
  }

  if (act.type === "recording") {
    const dot = 10 * S;
    const d = addView(22 * S, 23 * S, dot, dot, dangerColor());
    roundView(d, dot / 2);
    refs.pulseView = d;
    addLabelColor(42 * S, 16 * S, w - 62 * S, 24 * S, "Screen Recording", 16.5, 0.45, white(1), 0, false);
    refs.timeLabel = addLabelColor(42 * S, 42 * S, w - 62 * S, 30 * S, formatTime(nowSec() - (recording.since || nowSec())), 23, 0.5, white(1), 0, true);
    return;
  }

  if (act.type === "charging") {
    const full = battery.state === 3;
    refs.chargeIcon = addImage(w / 2 - 62 * S, 38 * S, 34 * S, 34 * S, ["bolt.fill"], 1);
    if (refs.chargeIcon) call(refs.chargeIcon, "setTintColor:", [chargingColor()], null);
    refs.chargeLabel = addLabelColor(w / 2 - 22 * S, 34 * S, 110 * S, 42 * S, Math.round(battery.level * 100) + "%", 32, 0.6, chargingColor(), 0, true);
    addLabelColor(0, 82 * S, w, 20 * S, full ? "Battery Full" : "Charging", 12.5, 0.0, secondaryColor(), 1, false);
    return;
  }

  if (act.type === "notification") {
    const iconS = 38 * S;
    addIconImage(16 * S, 18 * S, iconS, 9 * S, notification.icon, notification.bundle, ["bell.fill", "app.badge.fill"]);
    const tx = 16 * S + iconS + 12 * S;
    const tw = w - tx - 18 * S;
    addLabelColor(tx, 14 * S, tw, 20 * S, notification.title || "Notification", 15.5, 0.45, white(1), 0, false);
    addLabelColor(tx, 36 * S, tw, 46 * S, notification.message || "", 13, 0.0, secondaryColor(), 0, false, 2, 0);
    return;
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function makeMotionAnim(keyPath, fromValue, toValue, duration) {
  let anim = call(K("CASpringAnimation"), "animationWithKeyPath:", [keyPath], null);
  if (anim) {
    call(anim, "setFromValue:", [fromValue], null);
    call(anim, "setToValue:", [toValue], null);
    call(anim, "setMass:", [1.0], null);
    call(anim, "setStiffness:", [280.0], null);
    call(anim, "setDamping:", [24.0], null);
    call(anim, "setInitialVelocity:", [0.0], null);
    call(anim, "setDuration:", [duration], null);
    return anim;
  }
  anim = call(K("CABasicAnimation"), "animationWithKeyPath:", [keyPath], null);
  if (!anim) return null;
  call(anim, "setFromValue:", [fromValue], null);
  call(anim, "setToValue:", [toValue], null);
  call(anim, "setDuration:", [duration], null);
  const tf = call(K("CAMediaTimingFunction"), "functionWithName:", ["easeInEaseOut"], null);
  if (tf) call(anim, "setTimingFunction:", [tf], null);
  return anim;
}

function animateWindowRect(oldRect, newRect, newRadius) {
  try {
    if (!ui || !ui.container || !oldRect || !newRect) return;
    const ow = oldRect[2], oh = oldRect[3], nw = newRect[2], nh = newRect[3];
    if (ow <= 0 || oh <= 0 || nw <= 0 || nh <= 0) return;
    const layer = call(ui.container, "layer", [], null);
    if (!layer) return;
    const oldCenter = [oldRect[0] + ow / 2, oldRect[1] + oh / 2];
    const newCenter = [newRect[0] + nw / 2, newRect[1] + nh / 2];
    if (Math.abs(oldCenter[0] - newCenter[0]) > 0.5 || Math.abs(oldCenter[1] - newCenter[1]) > 0.5) {
      const a = makeMotionAnim("position",
        call(K("NSValue"), "valueWithCGPoint:", [oldCenter], null),
        call(K("NSValue"), "valueWithCGPoint:", [newCenter], null), 0.46);
      if (a) call(layer, "addAnimation:forKey:", [a, "hi.position"], null);
    }
    if (Math.abs(ow - nw) > 0.5 || Math.abs(oh - nh) > 0.5) {
      const a = makeMotionAnim("bounds",
        call(K("NSValue"), "valueWithCGRect:", [[0, 0, ow, oh]], null),
        call(K("NSValue"), "valueWithCGRect:", [[0, 0, nw, nh]], null), 0.46);
      if (a) call(layer, "addAnimation:forKey:", [a, "hi.bounds"], null);
    }
    if (Math.abs(lastRadius - newRadius) > 0.5) {
      const a = makeMotionAnim("cornerRadius", lastRadius, newRadius, 0.40);
      if (a) call(layer, "addAnimation:forKey:", [a, "hi.radius"], null);
    }
  } catch (e) {}
}

function fadeInContent() {
  try {
    if (!ui || !ui.content) return;
    const layer = call(ui.content, "layer", [], null);
    if (!layer) return;
    call(layer, "setOpacity:", [1.0], null);
    const a = call(K("CABasicAnimation"), "animationWithKeyPath:", ["opacity"], null);
    if (a) {
      call(a, "setFromValue:", [0.0], null);
      call(a, "setToValue:", [1.0], null);
      call(a, "setDuration:", [0.2], null);
      const tf = call(K("CAMediaTimingFunction"), "functionWithName:", ["easeOut"], null);
      if (tf) call(a, "setTimingFunction:", [tf], null);
      call(layer, "addAnimation:forKey:", [a, "hi.fade"], null);
    }
  } catch (e) {}
}

function render(now) {
  const geo = screenGeometry();
  cachedGeo = geo;
  if (!ensureWindow()) return;
  if (!active) { hideIsland(); return; }
  if (!geo.landscape) {
    hideIsland();
    return;
  }

  // Pick the activity to show.
  let act = pickActivity(now);
  if (!act) {
    clearIslandVisual();
    // Keep the (transparent) window around as a top-center touch hotspot when showOnTouch is on.
    if (ui && ui.win) call(ui.win, "setHidden:", [!pref("showOnTouch")], null);
    return;
  }

  if (act.type !== currentType) {
    currentType = act.type;
    currentSignature = "";
    expandedByUser = false;
  }
  const expanded = expandedByUser && supportsExpand(act.type);
  const S = currentScale();
  const sig = activitySignature(act, expanded);
  const size = sizeFor(act, expanded, S);
  const w = Math.min(size[0], geo.W - 16), h = size[1];
  const x = Math.round((geo.W - w) / 2);
  const y = Math.round(topOffset());
  const rect = [x, y, w, h];

  if (pendingSwap && pendingSwap.sig === sig) {
    // A previous render started a size-changing morph; its timer will build the new content.
    call(ui.win, "setHidden:", [false], null);
    call(ui.container, "setHidden:", [false], null);
    windowVisible = true;
    currentAct = act;
    return;
  }
  if (pendingSwap && pendingSwap.sig !== sig) pendingSwap = null;

  const needsRebuild = (sig !== currentSignature) || !lastRect || lastRect[2] !== w || lastRect[3] !== h;
  if (needsRebuild) {
    const oldRect = lastRect;
    const oldSig = currentSignature;
    const radius = expanded ? Math.round(Math.min(34 * S, h * 0.30)) : Math.round(h / 2);
    call(ui.container, "setHidden:", [false], null);
    call(ui.container, "setBackgroundColor:", [black(1)], null);
    call(ui.container, "setClipsToBounds:", [true], null);
    const clayer = call(ui.container, "layer", [], null);
    if (clayer) {
      call(clayer, "setCornerRadius:", [radius], null);
      call(clayer, "setCornerCurve:", ["continuous"], null);
    }
    const sizeChanged = !!oldRect && (Math.abs(oldRect[2] - w) > 0.5 || Math.abs(oldRect[3] - h) > 0.5);
    if (sizeChanged) {
      // Keep the old content while the black shape morphs; swap in the new layout near the end
      // so a big empty card or tiny content in a big card never shows.
      call(ui.container, "setFrame:", [rect], null);
      animateWindowRect(oldRect, rect, radius);
      hitTargets = [];
      lastRect = rect;
      lastRadius = radius;
      pendingSwap = { sig: sig, act: act, expanded: expanded, w: w, h: h, S: S };
      const p = pendingSwap;
      after(0.17, () => {
        if (pendingSwap !== p || !active) return;
        pendingSwap = null;
        clearContent();
        if (ui.content) call(ui.content, "setFrame:", [[0, 0, p.w, p.h]], null);
        if (p.expanded) buildExpanded(p.act, p.w, p.h, p.S);
        else buildCompact(p.act, p.w, p.h, p.S);
        fadeInContent();
        currentSignature = p.sig;
        updateDynamic(nowSec());
      });
    } else {
      clearContent();
      call(ui.container, "setFrame:", [rect], null);
      if (ui.content) call(ui.content, "setFrame:", [[0, 0, w, h]], null);
      if (expanded) buildExpanded(act, w, h, S);
      else buildCompact(act, w, h, S);
      if (oldRect) animateWindowRect(oldRect, rect, radius);
      fadeInContent();
      lastRect = rect;
      lastRadius = radius;
      currentSignature = sig;
    }
  } else {
    const frame = call(ui.container, "frame", [], null);
    if (!Array.isArray(frame) || Math.abs(frame[0] - x) > 0.5 || Math.abs(frame[1] - y) > 0.5 || Math.abs(frame[2] - w) > 0.5 || Math.abs(frame[3] - h) > 0.5) {
      call(ui.container, "setFrame:", [rect], null);
      if (ui.content) call(ui.content, "setFrame:", [[0, 0, w, h]], null);
      lastRect = rect;
    }
    call(ui.container, "setHidden:", [false], null);
  }
  call(ui.win, "setHidden:", [false], null);
  windowVisible = true;
  if (!firstShownLogged) {
    firstShownLogged = true;
    log("HI: island shown type=" + act.type + " rect=" + rect.join(","));
  }
  currentAct = act;
  lastRenderAt = now;
  updateDynamic(now);
}

function updateDynamic(now) {
  if (!currentType || !ui) return;
  try {
    if (currentType === "media") {
      if (refs.playIcon) {
        const sym = media.playing ? "pause.fill" : "play.fill";
        if (refs.playSymbol !== sym) {
          const img = symbolImage([sym, "play.fill"]);
          if (img) { call(refs.playIcon, "setImage:", [img], null); refs.playSymbol = sym; }
        }
      }
      const elapsed = mediaElapsed(now);
      const dur = media.duration || 0;
      if (refs.elapsedLabel) call(refs.elapsedLabel, "setText:", [formatTime(elapsed)], null);
      if (refs.durationLabel) {
        const rem = dur > 0 ? Math.max(0, dur - elapsed) : 0;
        call(refs.durationLabel, "setText:", ["-" + formatTime(rem)], null);
      }
      if (refs.progressFill && refs.progressWidth) {
        const p = dur > 0 ? clamp(elapsed / dur, 0, 1) : 0;
        const fw = Math.max(1, refs.progressWidth * p);
        const f = call(refs.progressFill, "frame", [], [0, 0, 1, 4]);
        call(refs.progressFill, "setFrame:", [[refs.progressX || 20, f[1], fw, f[3]]], null);

      }
      updateWave(now);
      return;
    }
    if (currentType === "timer") {
      if (refs.timeLabel) call(refs.timeLabel, "setText:", [formatTime(timerRemaining(now))], null);
      return;
    }
    if (currentType === "recording") {
      if (refs.timeLabel) {
        const elapsed = recording.since ? now - recording.since : 0;
        call(refs.timeLabel, "setText:", [formatTime(elapsed)], null);
      }
      return;
    }
    if (currentType === "charging") {
      if (refs.chargeLabel) call(refs.chargeLabel, "setText:", [Math.round(battery.level * 100) + "%"], null);
      return;
    }
    if (currentType === "volume") {
      if (refs.volFill && refs.volWidth) {
        const v = clamp(volume.value < 0 ? 0 : volume.value, 0, 1);
        const f = call(refs.volFill, "frame", [], [0, 0, 1, 5]);
        call(refs.volFill, "setFrame:", [[refs.volBarX || 38, f[1], Math.max(1, refs.volWidth * v), f[3]]], null);
      }
      if (refs.volLabel) call(refs.volLabel, "setText:", [Math.round(clamp(volume.value < 0 ? 0 : volume.value, 0, 1) * 100) + "%"], null);
      if (refs.volIcon) {
        const v = clamp(volume.value < 0 ? 0 : volume.value, 0, 1);
        const sym = v <= 0.001 ? "speaker.slash.fill" : v < 0.34 ? "speaker.fill" : v < 0.67 ? "speaker.wave.1.fill" : v < 0.95 ? "speaker.wave.2.fill" : "speaker.wave.3.fill";
        if (refs.volSymbol !== sym) {
          const img = symbolImage([sym, "speaker.wave.2.fill"]);
          if (img) { call(refs.volIcon, "setImage:", [img], null); refs.volSymbol = sym; }
        }
      }
    }
  } catch (e) {}
}

function updateWave(now) {
  if (refs.wave && refs.wave.length) {
    for (const bar of refs.wave) {
      const v = media.playing
        ? 0.5 + 0.5 * Math.sin(now * 7.4 + bar.phase + Math.sin(now * 3.2 + bar.i) * 0.9)
        : 0.28 + 0.12 * (bar.i % 2);
      const hh = bar.minH + (bar.maxH - bar.minH) * v;
      call(bar.view, "setFrame:", [[bar.x, bar.centerY - hh / 2, bar.w, hh]], null);
    }
  }
  updateMarquee(now);
  if (refs.pulseView) {
    try {
      const t = 0.55 + 0.45 * Math.sin(now * 5.0);
      call(refs.pulseView, "setAlpha:", [t], null);
    } catch (e) {}
  }
}

// ---------------------------------------------------------------------------
// Touches and gestures
// ---------------------------------------------------------------------------
let touchState = null;

function touchArray(event) {
  const touches = call(event, "allTouches", [], null);
  if (!touches) return [];
  if (Array.isArray(touches)) return touches;
  const objs = call(touches, "allObjects", [], null);
  if (Array.isArray(objs)) return objs;
  if (touches.__h) return [touches];
  return [];
}

function touchPoint(touch, win) {
  // UITouch has -locationInView:, not locationInWindow. Passing our root view gives the point in the
  // same turned coordinate space the island is laid out in.
  let p = ui && ui.rootView ? call(touch, "locationInView:", [ui.rootView], null) : null;
  if (!Array.isArray(p)) p = call(touch, "locationInView:", [null], null);
  if (!Array.isArray(p)) p = [0, 0];
  let sx = num(p[0], 0), sy = num(p[1], 0);
  return { win, sx, sy, lx: sx, ly: sy };
}

function isOurWindow(win) {
  if (!win || !ui || !ui.win) return false;
  return num(call(win, "tag", [], -1), -1) === TAG;
}

function nearIslandZone(x, y, geo) {
  const S = currentScale();
  const cx = geo.W / 2;
  const band = Math.max(60 * S, topOffset() + BASE_HEIGHT * S + 28 * S);
  return Math.abs(x - cx) <= Math.max(160 * S, 110) && y >= 0 && y <= band;
}

function inIslandRect(x, y) {
  if (!lastRect) return false;
  return x >= lastRect[0] && x <= lastRect[0] + lastRect[2] && y >= lastRect[1] && y <= lastRect[1] + lastRect[3];
}

function handleTap(lx, ly) {
  const now = nowSec();
  if (!currentAct) return;
  if (currentAct.type === "idle") {
    idleVisibleUntil = now + 2.5;
    return;
  }
  if (currentAct.type === "volume") {
    volume.until = now + 1.5;
    return;
  }
  if (expandedByUser) {
    // Controls of the expanded Now Playing card come first.
    for (const t of hitTargets) {
      if (lx >= t.x && lx <= t.x + t.w && ly >= t.y && ly <= t.y + t.h) {
        try { t.fn(); } catch (e) {}
        return;
      }
    }
    haptic(0);
    expandedByUser = false;
    currentSignature = "";
    scheduleSoon(0);
    return;
  }
  if (supportsExpand(currentAct.type)) {
    haptic(0);
    expandedByUser = true;
    currentSignature = "";
    scheduleSoon(0);
  }
}

function revealIdle(now) {
  if (!pref("showOnTouch")) return;
  if (currentAct && currentAct.type !== "idle") return;
  idleVisibleUntil = now + 2.5;
  scheduleSoon(0);
}

function handleEvent(event) {
  if (!active || !event) return;
  if (!ensureWindow()) return;
  const geo = cachedGeo || screenGeometry();
  if (!geo.landscape) return;
  const touches = touchArray(event);
  if (!touches.length) return;
  const now = nowSec();
  for (const touch of touches) {
    try {
      const phase = num(call(touch, "phase", [], -1), -1);
      if (phase === 2 || phase < 0) continue;                 // stationary / unknown
      const win = call(touch, "window", [], null);
      const ours = isOurWindow(win);
      // Touches on other windows only matter when they begin, or while a touch that began on the
      // island is still moving/ending (our window is transparent to touches).
      if (!ours && phase !== 0 && !touchState) continue;
      const p = touchPoint(touch, win);
      const sx = p.sx, sy = p.sy;
      if (!firstTouchDetail) {
        firstTouchDetail = true;
        const wt = win ? num(call(win, "tag", [], -1), -1) : -1;
        log("HI: first touch phase=" + phase + " x=" + Math.round(sx) + " y=" + Math.round(sy) + " tag=" + wt + " geo=" + (cachedGeo ? cachedGeo.W + "x" + cachedGeo.H : "?"));
      }
      const pt = p;
      if (phase === 0) {                                      // UITouchPhaseBegan
        if (currentAct && inIslandRect(sx, sy)) {
          touchState = { sx, sy, started: Date.now(), moved: false };
        } else {
          if (expandedByUser && !inIslandRect(sx, sy)) {
            expandedByUser = false;
            currentSignature = "";
            scheduleSoon(0);
          }
          if (nearIslandZone(sx, sy, geo)) revealIdle(now);
        }
      } else if (phase === 1) {                               // Moved
        if (touchState) {
          const dx = sx - touchState.sx, dy = sy - touchState.sy;
          if (Math.abs(dx) > 12 || Math.abs(dy) > 12) touchState.moved = true;
          if (expandedByUser && dy < -28 && Math.abs(dx) < 80) {
            haptic(0);
            expandedByUser = false;
            currentSignature = "";
            touchState = null;
            scheduleSoon(0);
          }
        }
      } else if (phase === 3 || phase === 4) {                // Ended / Cancelled
        if (touchState) {
          const dur = (Date.now() - touchState.started) / 1000;
          const dx = sx - touchState.sx, dy = sy - touchState.sy;
          if (phase === 3 && touchState.moved && currentType === "notification" && (dx < -40 || dy < -28)) {
            haptic(0);
            notification.active = false;
            notification.hideAt = 0;
            expandedByUser = false;
            currentSignature = "";
            scheduleSoon(0);
          } else if (phase === 3 && touchState.moved && currentType === "media" && Math.abs(dx) > 45 && Math.abs(dy) < 45) {
            haptic(0);
            if (dx < 0) mediaNext(); else mediaPrev();       // swipe left = next, right = previous
          } else if (phase === 3 && !touchState.moved) {
            if (dur >= 0.45) {
              if (currentAct && supportsExpand(currentAct.type) && !expandedByUser) {
                haptic(1);
                expandedByUser = true;
                currentSignature = "";
                scheduleSoon(0);
              }
            } else if (lastRect) {
              handleTap(sx - lastRect[0], sy - lastRect[1]);
            }
          }
          touchState = null;
        }
      }
    } catch (e) {}
  }
}

let firstEventLogged = false;
let firstTouchDetail = false;
function onHitTest(self, orig, point, event) {
  try {
    if (!active || !ui || !ui.win || !isOurWindow(self)) return orig(point, event);
    const geo = cachedGeo || screenGeometry();
    if (!geo.landscape) return null;
    let p = point;
    if (ui.rootView) {
      const q = call(ui.rootView, "convertPoint:fromView:", [point, null], null);
      if (Array.isArray(q)) p = q;
    }
    const x = num(p[0], 0), y = num(p[1], 0);
    if (windowVisible && lastRect && x >= lastRect[0] && x <= lastRect[0] + lastRect[2] && y >= lastRect[1] && y <= lastRect[1] + lastRect[3]) {
      return orig(point, event);
    }
    if (!windowVisible && pref("showOnTouch") && nearIslandZone(x, y, geo)) return orig(point, event);
    return null;                                   // everything else passes through to the app/home screen
  } catch (e) { return orig(point, event); }
}

function onSendEvent(self, orig, event) {
  if (active && (windowVisible || pref("showOnTouch"))) {
    try {
      if (!firstEventLogged) { firstEventLogged = true; log("HI: first touch event"); }
      handleEvent(event);
    } catch (e) {}
  }
  orig();
  return undefined;
}

// ---------------------------------------------------------------------------
// Settings and lifecycle
// ---------------------------------------------------------------------------
let soonScheduled = false;
function scheduleSoon(ms) {
  if (soonScheduled) return;
  soonScheduled = true;
  after(Math.max(0.02, (ms || 0) / 1000), () => {
    soonScheduled = false;
    if (active) tick();
  });
}

function onPrefsChanged() {
  currentSignature = "";
  if (pref("notifications")) installNotificationHooks();
  if (ui && ui.win) call(ui.win, "setHidden:", [true], null);
  lastRect = null;
  scheduleSoon(0);
}

function onTweakSwitch(state) {
  active = !!state;
  if (!active) hideIsland();
  else scheduleSoon(0);
}

let firstTick = true;
let tickErrorLogs = 0;
function tick() {
  if (!active) return;
  const now = nowSec();
  try {
    if (firstTick) log("HI: tick begin " + device.model + " " + device.system);
    // Volume fallback (also catches changes made from Control Center or hardware keys).
    if (pref("volume")) {
      const v = currentVolume();
      if (isFinite(v)) {
        if (!volume.hasShown) volume.lastSeen = v;
        else if (Math.abs(v - volume.lastSeen) > 0.005) {
          showVolume(v);
        }
        volume.lastSeen = v;
      }
    }
    if (firstTick) log("HI: sampled volume");
    sampleBattery();
    if (firstTick) log("HI: sampled battery " + battery.state + " " + battery.level);
    sampleMedia(now);
    if (firstTick) log("HI: sampled media active=" + media.active + " title=" + media.title);
    sampleRecording(now);
    if (firstTick) log("HI: sampled recording active=" + recording.active);
    sampleTimer(now);
    if (firstTick) log("HI: sampled timer active=" + timerState.active);
    sampleActivities();
    if (firstTick) log("HI: sampled activities primary=" + (generic.primary ? generic.primary.title : "-"));
    if (notification.active) {
      if ((notification.hideAt && now >= notification.hideAt) || (notification.until && now >= notification.until)) {
        notification.active = false;
        notification.hideAt = 0;
        currentSignature = "";
      }
    }
    // Expire idle visibility and volume state naturally; render decides what to show.
    if (idleVisibleUntil && now > idleVisibleUntil && (!currentAct || currentAct.type === "idle")) {
      idleVisibleUntil = 0;
    }
    render(now);
    if (firstTick) {
      firstTick = false;
      const rb = ui && ui.rootView ? call(ui.rootView, "bounds", [], null) : null;
      log("HI: first render ok " + (cachedGeo ? cachedGeo.W + "x" + cachedGeo.H + " landscape=" + cachedGeo.landscape + " orient=" + cachedGeo.orientation + " scene=" + cachedGeo.sceneOrientation + " sb=" + cachedGeo.sbOrientation + " dev=" + cachedGeo.deviceOrientation : "nogeo") + " root=" + JSON.stringify(rb) + " role=" + cachedSceneRole + " type=" + currentType);
    }
  } catch (e) {
    if (tickErrorLogs++ < 5) log("HI: tick error " + e);
  }
}

function waveTick() {
  if (!active) return;
  try {
    if (currentType === "media" && media.active && media.playing) updateWave(nowSec());
  } catch (e) {}
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
let hooked = 0;
let hooksInstalled = false;
function installHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  try { if (hook("SpringBoard", "sendEvent:", onSendEvent)) hooked++; } catch (e) { log("HI: sendEvent hook error " + e); }
  try { if (hook("UIWindow", "hitTest:withEvent:", onHitTest)) hooked++; } catch (e) { log("HI: hitTest hook error " + e); }
  try { if (hook("SBVolumeControl", "_presentVolumeHUDWithVolume:", onVolumeHUD)) hooked++; } catch (e) { log("HI: volume hook error " + e); }
  if (pref("notifications")) installNotificationHooks();
  log("HI: hooks installed " + hooked);
}

onPrefs(onPrefsChanged);
onSwitch(onTweakSwitch);
every(POLL, tick);
every(0.16, waveTick);
log("HI: loaded " + device.model + " iOS " + device.system);
after(0.4, () => {
  if (!active) return;
  tick();
  installHooks();
});
log("Horizontal Island started (" + device.model + ", iOS " + device.system + ")");
