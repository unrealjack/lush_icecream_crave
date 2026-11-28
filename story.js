const story = document.querySelector(".story");
const stage = story.querySelector(".stage");
const header = document.querySelector(".site-head");
const toggle = story.querySelector(".film-toggle");
const video = story.querySelector(".film-video");
const cue = story.querySelector(".scroll-cue");
const meter = story.querySelector(".progress");
const playbackStatus = story.querySelector(".film-status");
const filmStillsLink = story.querySelector(".film-stills-link");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const { width, height, columns, framesPerSheet, frameDirectory, preview, chapters, cupPlaybackTime } = LUSH_FILM;
const fullSize = { width, height, columns };
const timeline = [
  { start: 0, end: 0.48 },
  { start: 0.49, end: 0.95, fadeStart: 0.47, fadeEnd: 0.57 }
];
const clips = [...story.querySelectorAll(".clip")].map((canvas, index) => ({
  canvas,
  context: canvas.getContext("2d", { alpha: false }),
  drawnImage: null,
  drawnPosition: -1,
  opacity: 0,
  previewImage: null,
  previewRequested: false,
  previewFrames: Math.ceil(chapters[index].frames / preview.step),
  ...chapters[index],
  ...timeline[index]
}));
const sheets = new Map();
const failedSheets = new Set();
let activeRequests = 0;
let frame = 0;
let scrollReady = false;
let scrollNeedsMeasure = true;
let scrollStart = 0;
let scrollDistance = 1;
let scrollProgress = null;
let scrollTarget = null;
let lastScrollTick = null;
let direction = 1;
let watchScrollY = null;

function clamp(value) {
  return Math.max(0, Math.min(1, value));
}

function scheduleStory() {
  if (!frame) frame = requestAnimationFrame(updateStory);
}

function setStatus(message, offerStills = false) {
  if (playbackStatus.textContent !== message) playbackStatus.textContent = message;
  filmStillsLink.hidden = !offerStills;
}

function alignedFragment() {
  const target = document.getElementById(location.hash.slice(1));
  if (!target || target === document.body || story.contains(target)) return null;

  const margin = parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
  const root = document.documentElement;
  const destination = Math.min(target.getBoundingClientRect().top + scrollY - margin,
    root.scrollHeight - root.clientHeight);
  return Math.abs(scrollY - destination) < 2 ? target : null;
}

function syncScrollMode() {
  const enabled = scrollReady && !reducedMotion.matches;
  if (story.classList.contains("is-scrollable") !== enabled) {
    const fragment = alignedFragment();
    story.classList.toggle("is-scrollable", enabled);
    fragment?.scrollIntoView({ block: "start" });
    scrollNeedsMeasure = true;
    scrollProgress = null;
    scrollTarget = null;
    lastScrollTick = null;
  }
  scheduleStory();
}

function decodeImage(url, onReady, onError) {
  const image = new Image();
  const ready = () => onReady(image);
  const canDecode = typeof image.decode === "function";
  image.decoding = "async";
  if (!canDecode) {
    image.onload = ready;
    image.onerror = onError;
  }
  image.src = url;
  if (canDecode) image.decode().then(ready, onError);
}

function loadPreview(clip) {
  if (clip.previewRequested) return;
  clip.previewRequested = true;
  decodeImage(preview.directory + "/" + clip.name + ".webp?v=16", image => {
    clip.previewImage = image;
    if (clip === clips[0]) scrollReady = true;
    syncScrollMode();
  }, () => { clip.previewRequested = false; });
}

function loadSheet(clip, sheetNumber) {
  if (sheetNumber < 0 || sheetNumber * framesPerSheet >= clip.frames) return null;
  const key = clip.name + "-" + String(sheetNumber).padStart(2, "0");
  const cached = sheets.get(key);
  if (cached) {
    sheets.delete(key);
    sheets.set(key, cached);
    return cached.image;
  }
  if (activeRequests >= 3 || failedSheets.has(key)) return null;

  const entry = { image: null };
  sheets.set(key, entry);
  activeRequests += 1;
  decodeImage(frameDirectory + "/" + key + ".webp?v=16", image => {
    activeRequests -= 1;
    entry.image = image;
    if (clip === clips[0] && sheetNumber === 0) scrollReady = true;
    while (sheets.size > 4) {
      const oldestReady = [...sheets].find(([, value]) => value.image && value !== entry);
      if (!oldestReady) break;
      sheets.delete(oldestReady[0]);
    }
    syncScrollMode();
  }, () => {
    activeRequests -= 1;
    sheets.delete(key);
    failedSheets.add(key);
    scheduleStory();
  });
  return null;
}

function drawTile(clip, image, tile, geometry, opacity) {
  const { width: tileWidth, height: tileHeight, columns: tilesAcross } = geometry;
  const x = (tile % tilesAcross) * tileWidth;
  const y = Math.floor(tile / tilesAcross) * tileHeight;
  clip.context.globalAlpha = opacity;
  clip.context.drawImage(image, x, y, tileWidth, tileHeight, 0, 0, width, height);
}

function drawPosition(clip, position, previewImage = null) {
  const geometry = previewImage ? preview : fullSize;
  const sheetSize = previewImage ? clip.previewFrames : framesPerSheet;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const lowerSheet = Math.floor(lower / sheetSize);
  const base = previewImage || loadSheet(clip, lowerSheet);
  if (!base) return false;

  const upperSheet = Math.floor(upper / sheetSize);
  const following = upperSheet === lowerSheet ? base : loadSheet(clip, upperSheet);
  const blend = following ? position - lower : 0;
  const drawnPosition = lower + blend;
  if (clip.drawnImage !== base || clip.drawnPosition !== drawnPosition) {
    drawTile(clip, base, lower % sheetSize, geometry, 1);
    if (blend > 0) drawTile(clip, following, upper % sheetSize, geometry, blend);
    clip.drawnImage = base;
    clip.drawnPosition = drawnPosition;
  }
  return true;
}

function updateMeter(progress) {
  const cupStart = watchScrollY === null ? clips[1].fadeEnd : cupPlaybackTime / video.duration;
  let chapter = "intro";
  if (progress >= .13) chapter = progress < cupStart ? "scoop" : "cup";
  if (story.dataset.chapter !== chapter) story.dataset.chapter = chapter;
  const value = String(progress);
  if (meter.style.getPropertyValue("--progress") !== value) {
    meter.style.setProperty("--progress", value);
    cue.style.opacity = String(1 - clamp(progress / .10));
  }
}

function frameAtProgress(clip, progress) {
  const position = clamp((progress - clip.start) / (clip.end - clip.start));
  return Math.round(position * (clip.frames - 1) * 8) / 8;
}

function warmSheetAt(progress) {
  const cup = clips[1];
  const boundary = direction > 0 ? cup.fadeStart : cup.fadeEnd;
  const clip = progress < boundary ? clips[0] : cup;
  const sheet = Math.floor(frameAtProgress(clip, progress) / framesPerSheet);
  loadSheet(clip, sheet);
  return (clip.end - clip.start) * framesPerSheet / (clip.frames - 1);
}

function showClip(clip, opacity) {
  if (clip.opacity === opacity) return;
  clip.opacity = opacity;
  clip.canvas.style.opacity = String(opacity);
}

function paintStory(progress, target) {
  let visible = false;
  const cup = clips[1];
  const fade = clamp((progress - cup.fadeStart) / (cup.fadeEnd - cup.fadeStart));
  const dissolve = fade * fade * (3 - 2 * fade);

  for (const [index, clip] of clips.entries()) {
    const opacity = index === 0 ? Number(fade < 1 || !cup.drawnImage) : dissolve;
    if (opacity > 0) {
      const framePosition = frameAtProgress(clip, progress);
      if (!drawPosition(clip, framePosition) && clip.previewImage) {
        const previewPosition = Math.min(clip.previewFrames - 1, framePosition / preview.step);
        drawPosition(clip, previewPosition, clip.previewImage);
      }
    }
    const shown = clip.drawnImage ? opacity : 0;
    showClip(clip, shown);
    visible ||= shown > 0;
  }

  // Load the landing frame before looking ahead by one sheet in the direction of travel.
  const sheetSpan = warmSheetAt(target);
  warmSheetAt(clamp(target + direction * sheetSpan));
  story.classList.toggle("has-film-frame", visible);
  updateMeter(progress);
}

function updateScroll(now) {
  if (scrollNeedsMeasure) {
    scrollStart = story.getBoundingClientRect().top + scrollY - header.offsetHeight;
    scrollDistance = Math.max(1, story.offsetHeight - stage.offsetHeight);
    scrollNeedsMeasure = false;
  }
  const target = clamp((scrollY - scrollStart) / scrollDistance);
  if (scrollTarget !== null && target !== scrollTarget) direction = Math.sign(target - scrollTarget);
  scrollTarget = target;
  if (scrollProgress === null) scrollProgress = target;
  const elapsed = lastScrollTick === null ? 1000 / 60 : Math.min(50, now - lastScrollTick);
  const remaining = target - scrollProgress;
  const next = Math.abs(remaining) * scrollDistance < 1
    ? target
    : scrollProgress + remaining * (1 - Math.exp(-elapsed / 45));

  // Time-based easing gives the same response at different display refresh rates.
  scrollProgress = next;
  paintStory(next, target);
  lastScrollTick = next === target ? null : now;
  if (next !== target) scheduleStory();
}

function updateStory(now) {
  frame = 0;
  if (watchScrollY !== null) return;
  if (story.classList.contains("is-scrollable")) {
    updateScroll(now);
  } else {
    for (const clip of clips) showClip(clip, 0);
    story.classList.remove("has-film-frame");
    story.removeAttribute("data-chapter");
  }
}

function prepareScroll() {
  if (!reducedMotion.matches && clips.every(clip => clip.context)) {
    for (const clip of clips) loadPreview(clip);
    loadSheet(clips[0], 0);
  }
  syncScrollMode();
}

function resetWatch() {
  watchScrollY = null;
  video.pause();
  story.classList.remove("has-video-frame");
  toggle.textContent = "Play film";
  setStatus("");
  scrollProgress = null;
  scrollTarget = null;
  lastScrollTick = null;
  scheduleStory();
}

function failWatch() {
  if (watchScrollY === null) return;
  resetWatch();
  setStatus("The film could not load. Try Play film again.", true);
}

toggle.addEventListener("click", () => {
  if (watchScrollY !== null && !video.paused && !video.ended) {
    video.pause();
    return;
  }

  const restart = watchScrollY === null || video.ended;
  watchScrollY = scrollY;
  if (video.error) video.load();
  if (restart) video.currentTime = 0;
  toggle.textContent = "Pause film";
  setStatus(video.readyState < 3 ? "Loading film…" : "");
  video.play().catch(error => {
    if (error.name !== "AbortError") failWatch();
  });
});

video.addEventListener("playing", () => {
  if (watchScrollY === null) return;
  story.classList.add("has-video-frame");
  updateMeter(clamp(video.currentTime / video.duration));
  setStatus("");
});

video.addEventListener("pause", () => {
  if (watchScrollY === null || video.ended || !video.paused) return;
  toggle.textContent = "Resume film";
  setStatus("");
});

video.addEventListener("ended", () => {
  if (watchScrollY === null) return;
  toggle.textContent = "Replay film";
  updateMeter(1);
});

video.addEventListener("waiting", () => {
  if (watchScrollY !== null && !video.paused) setStatus("Loading film…");
});

video.addEventListener("timeupdate", () => {
  if (watchScrollY !== null && video.duration > 0) updateMeter(clamp(video.currentTime / video.duration));
});

video.addEventListener("error", failWatch);

document.addEventListener("click", event => {
  if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const link = event.target.closest('a[href^="#"]');
  const destination = link && document.getElementById(link.hash.slice(1));
  if (!destination) return;

  const heading = document.getElementById(destination.getAttribute("aria-labelledby"));
  const target = link.hasAttribute("data-focus-film") && !toggle.hidden
    ? toggle
    : heading || (destination === document.body ? document.getElementById("lush-title") : destination);
  requestAnimationFrame(() => target.focus({ preventScroll: true }));
});

function markScrollDirty() {
  scrollNeedsMeasure = true;
  scheduleStory();
}

addEventListener("scroll", () => {
  if (watchScrollY !== null && !reducedMotion.matches && Math.abs(scrollY - watchScrollY) > 8) resetWatch();
  scheduleStory();
}, { passive: true });
addEventListener("resize", markScrollDirty);
if (typeof ResizeObserver === "function") new ResizeObserver(markScrollDirty).observe(stage);
reducedMotion.addEventListener("change", () => {
  if (reducedMotion.matches && watchScrollY !== null) resetWatch();
  prepareScroll();
});

toggle.hidden = false;
prepareScroll();
