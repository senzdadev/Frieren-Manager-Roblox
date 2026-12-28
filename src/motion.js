// LiquidBounce Nextgen Motion Engine for Frieren Manager
// Elastic Liquid Pill, 4 Directional Tab Transitions, ClickGUI Spotlight,
// 60fps Blue Moon Weed / Mana Particle Canvas, HUD Toast Stack

import { icon } from './icons.js';
import { escapeHtml } from './state.js';

const REDUCED_MQ = window.matchMedia('(prefers-reduced-motion: reduce)');
let motionConfig = {
  style: 'liquid-slide',
  speed: 1.0,
  reducedMotion: false,
  manaParticles: true,
  cursorSpotlight: true,
};

export function isOsReducedMotion() {
  return Boolean(REDUCED_MQ.matches);
}

export function isReducedMotion() {
  return Boolean(motionConfig.reducedMotion || motionConfig.style === 'off');
}

export function applyMotionSettings(settings) {
  motionConfig = {
    style: settings.motionStyle || 'liquid-slide',
    speed: Math.max(0.5, Math.min(2.0, Number(settings.motionSpeed || 1.0))),
    reducedMotion: Boolean(settings.reducedMotion),
    manaParticles: settings.manaParticles !== false,
    cursorSpotlight: settings.cursorSpotlight !== false,
  };

  const effectiveStyle = isReducedMotion() ? 'off' : motionConfig.style;
  document.documentElement.dataset.motion = effectiveStyle;
  document.documentElement.style.setProperty(
    '--motion-scale',
    effectiveStyle === 'off' ? '0' : String((1 / motionConfig.speed).toFixed(3))
  );
  document.body.classList.toggle('reduced-motion', isReducedMotion());
  document.body.classList.toggle('no-particles', !motionConfig.manaParticles || isReducedMotion());
  document.body.classList.toggle('no-spotlight', !motionConfig.cursorSpotlight || isReducedMotion());

  manaEngine.syncState();
}

// ---------- 1. Elastic Morphing Tab Pill ("Liquid Pill") ----------
let pillResetTimer = null;

export function moveLiquidPill(barEl, pillEl, targetBtn, animate = true) {
  if (!barEl || !pillEl || !targetBtn) return;
  const barRect = barEl.getBoundingClientRect();
  const btnRect = targetBtn.getBoundingClientRect();
  const targetX = btnRect.left - barRect.left;
  const targetW = btnRect.width;

  const prevX = parseFloat(pillEl.style.getPropertyValue('--pill-x')) || targetX;
  const dist = Math.abs(targetX - prevX);

  if (!animate || isReducedMotion()) {
    pillEl.style.transition = 'none';
    pillEl.style.setProperty('--pill-x', `${targetX}px`);
    pillEl.style.setProperty('--pill-w', `${targetW}px`);
    pillEl.style.setProperty('--pill-stretch', '1');
    pillEl.offsetHeight; // force flush
    pillEl.style.transition = '';
    return;
  }

  // Elastic horizontal stretch during transit, then spring snap
  const stretch = Math.min(1.26, 1 + dist / 480);
  pillEl.classList.add('liquid-transit');
  pillEl.style.setProperty('--pill-x', `${targetX}px`);
  pillEl.style.setProperty('--pill-w', `${targetW}px`);
  pillEl.style.setProperty('--pill-stretch', String(stretch.toFixed(3)));

  clearTimeout(pillResetTimer);
  const settleMs = Math.round(130 / motionConfig.speed);
  pillResetTimer = setTimeout(() => {
    pillEl.style.setProperty('--pill-stretch', '1');
    setTimeout(() => pillEl.classList.remove('liquid-transit'), Math.round(220 / motionConfig.speed));
  }, settleMs);
}

export function moveSubtabPill(barEl, pillEl, targetBtn, prevRect = null) {
  if (!barEl || !pillEl || !targetBtn) return null;
  const barRect = barEl.getBoundingClientRect();
  const btnRect = targetBtn.getBoundingClientRect();
  const nextX = btnRect.left - barRect.left;
  const nextW = btnRect.width;

  if (prevRect && !isReducedMotion()) {
    pillEl.style.transition = 'none';
    pillEl.style.setProperty('--sub-x', `${prevRect.x}px`);
    pillEl.style.setProperty('--sub-w', `${prevRect.w}px`);
    pillEl.offsetHeight;
    pillEl.style.transition = '';
  }

  pillEl.style.setProperty('--sub-x', `${nextX}px`);
  pillEl.style.setProperty('--sub-w', `${nextW}px`);
  return { x: nextX, w: nextW };
}

// ---------- 2. Directional 3D-Depth Tab Transitions + Stagger Cascade ----------
let activeTransitionCleanup = null;
const staggerTimers = new WeakMap();

export function applyStaggerCascade(container) {
  if (!container || isReducedMotion()) return;
  const items = container.querySelectorAll('.stagger-item');
  items.forEach((el, idx) => {
    const delay = Math.min(idx * 28, 280);
    el.style.setProperty('--stagger-delay', `${delay}ms`);
  });
  clearTimeout(staggerTimers.get(container));
  container.classList.remove('stagger-animate');
  container.offsetHeight;
  container.classList.add('stagger-animate');
  // Clear forwards-fill transform layer once cascade settles so WebView2 hit-testing stays crisp
  staggerTimers.set(
    container,
    setTimeout(() => container.classList.remove('stagger-animate'), Math.round(680 / motionConfig.speed))
  );
}

export function transitionTabs(fromPanel, toPanel, dir = 1) {
  if (!toPanel) return;
  if (activeTransitionCleanup) {
    activeTransitionCleanup();
    activeTransitionCleanup = null;
  }

  const clearClasses = (el) => {
    if (!el) return;
    el.classList.remove('animating', 'exit-to-left', 'exit-to-right', 'enter-from-left', 'enter-from-right');
  };

  if (!fromPanel || fromPanel === toPanel || isReducedMotion()) {
    document.querySelectorAll('.tab-panel').forEach((p) => {
      clearClasses(p);
      p.classList.toggle('active', p === toPanel);
    });
    return;
  }

  const exitCls = dir >= 0 ? 'exit-to-left' : 'exit-to-right';
  const enterCls = dir >= 0 ? 'enter-from-right' : 'enter-from-left';
  const exitMs = Math.round(165 / motionConfig.speed);
  const enterMs = Math.round(350 / motionConfig.speed);

  clearClasses(fromPanel);
  clearClasses(toPanel);
  fromPanel.classList.add('active', 'animating', exitCls);
  toPanel.classList.add('active', 'animating', enterCls);

  applyStaggerCascade(toPanel);

  // Zoltraak luminous ring flash
  if (motionConfig.style === 'zoltraak-zoom') {
    const flash = document.createElement('div');
    flash.className = 'zoltraak-flash';
    document.body.appendChild(flash);
    setTimeout(() => flash.remove(), Math.round(460 / motionConfig.speed));
  }

  const t1 = setTimeout(() => {
    fromPanel.classList.remove('active', 'animating', exitCls);
  }, exitMs);

  const t2 = setTimeout(() => {
    toPanel.classList.remove('animating', enterCls);
    activeTransitionCleanup = null;
  }, enterMs);

  activeTransitionCleanup = () => {
    clearTimeout(t1);
    clearTimeout(t2);
    clearClasses(fromPanel);
    fromPanel.classList.remove('active');
    clearClasses(toPanel);
    toPanel.classList.add('active');
  };
}

// ---------- 3. Throttled LiquidBounce ClickGUI Cursor Spotlight ----------
export function initCursorSpotlight() {
  let rafId = null;
  let lastEvent = null;

  document.addEventListener(
    'pointermove',
    (e) => {
      if (!motionConfig.cursorSpotlight || isReducedMotion()) return;
      if (document.getElementById('lb-select-menu')) return;
      lastEvent = e;
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (!lastEvent) return;
        const card = lastEvent.target?.closest?.('.glass-card');
        if (!card) return;
        const rect = card.getBoundingClientRect();
        card.style.setProperty('--mx', `${(lastEvent.clientX - rect.left).toFixed(1)}px`);
        card.style.setProperty('--my', `${(lastEvent.clientY - rect.top).toFixed(1)}px`);
      });
    },
    { passive: true }
  );
}

// ---------- 4. GPU-Light Offscreen-Sprite Blue Moon Weed & Mana Particle Canvas ----------
class ManaParticleEngine {
  constructor() {
    this.canvas = null;
    this.ctx = null;
    this.particles = [];
    this.raf = null;
    this.running = false;
    this.ecoPaused = false;
    this.ecoThrottled = false;
    this._lastFrameTime = 0;
    this.windowBlurred = false;
    this.palette = ['#67B8FF', '#E8C374', '#DCEBFF'];
    this.orbSprites = [];
    this.petalSprites = [];
  }

  init(canvas) {
    this.canvas = canvas;
    if (!canvas) return;
    this.ctx = canvas.getContext('2d');
    this.resize();
    this.refreshPalette();
    this.seed();

    window.addEventListener('resize', () => this.resize(), { passive: true });
    document.addEventListener('visibilitychange', () => this.syncState());
    window.addEventListener('blur', () => {
      this.windowBlurred = true;
      this.syncState();
    });
    window.addEventListener('focus', () => {
      this.windowBlurred = false;
      this.syncState();
    });
    this.syncState();
  }

  setEcoPaused(paused) {
    this.ecoPaused = Boolean(paused);
    this.syncState();
  }

  setEcoThrottled(throttled) {
    this.ecoThrottled = Boolean(throttled);
  }

  _buildSprite(color, isPetal) {
    const size = 32;
    const half = size / 2;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    if (!g) return c;

    // Soft radial glow halo (baked once — zero runtime shadowBlur!)
    const grad = g.createRadialGradient(half, half, 1, half, half, half);
    grad.addColorStop(0, color);
    grad.addColorStop(0.38, color);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = 0.42;
    g.fillStyle = grad;
    g.beginPath();
    g.arc(half, half, half, 0, Math.PI * 2);
    g.fill();

    // Crisp core shape
    g.globalAlpha = 1;
    g.fillStyle = color;
    if (isPetal) {
      g.translate(half, half);
      g.beginPath();
      g.moveTo(0, -8.5);
      g.quadraticCurveTo(5.8, 0, 0, 8.5);
      g.quadraticCurveTo(-5.8, 0, 0, -8.5);
      g.fill();
    } else {
      g.beginPath();
      g.arc(half, half, 4.2, 0, Math.PI * 2);
      g.fill();
    }
    return c;
  }

  refreshPalette() {
    const cs = getComputedStyle(document.documentElement);
    this.palette = [
      cs.getPropertyValue('--particle-1').trim() || '#67B8FF',
      cs.getPropertyValue('--particle-2').trim() || '#E8C374',
      cs.getPropertyValue('--particle-3').trim() || '#DCEBFF',
    ];
    this.orbSprites = this.palette.map((c) => this._buildSprite(c, false));
    this.petalSprites = this.palette.map((c) => this._buildSprite(c, true));
  }

  resize() {
    if (!this.canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.floor(this.w * dpr);
    this.canvas.height = Math.floor(this.h * dpr);
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  seed() {
    const count = 42;
    this.particles = Array.from({ length: count }, (_, i) => this.makeParticle(i < 14, true));
  }

  makeParticle(isPetal, randomY = false) {
    return {
      isPetal,
      x: Math.random() * (this.w || 1280),
      y: randomY ? Math.random() * (this.h || 800) : (this.h || 800) + 18,
      r: isPetal ? 3.2 + Math.random() * 3.4 : 1.1 + Math.random() * 2.1,
      vx: (Math.random() - 0.5) * 0.28,
      vy: -(0.16 + Math.random() * 0.36),
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.015,
      swayPhase: Math.random() * Math.PI * 2,
      swayAmp: 0.25 + Math.random() * 0.55,
      alpha: isPetal ? 0.32 + Math.random() * 0.32 : 0.28 + Math.random() * 0.45,
      colorIdx: isPetal ? (Math.random() < 0.72 ? 0 : 1) : Math.floor(Math.random() * 3),
    };
  }

  syncState() {
    document.body.classList.toggle('window-blurred', Boolean(this.windowBlurred || document.hidden));
    const shouldRun = Boolean(
      this.canvas &&
        motionConfig.manaParticles &&
        !isReducedMotion() &&
        !document.hidden &&
        !this.ecoPaused &&
        !this.windowBlurred
    );
    if (shouldRun && !this.running) {
      this.running = true;
      this.refreshPalette();
      this.loop();
    } else if (!shouldRun && this.running) {
      this.running = false;
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = null;
      if (this.ctx && (!motionConfig.manaParticles || isReducedMotion() || this.ecoPaused)) {
        this.ctx.clearRect(0, 0, this.w || 0, this.h || 0);
      }
    }
  }

  loop(now = performance.now()) {
    if (!this.running || !this.ctx) return;
    if (this.ecoThrottled && now - this._lastFrameTime < 33) {
      this.raf = requestAnimationFrame((ts) => this.loop(ts));
      return;
    }
    this._lastFrameTime = now;

    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);

    const speedMul = motionConfig.speed * (this.ecoThrottled ? 1.4 : 1);
    const step = this.ecoThrottled ? 2 : 1;
    for (let i = 0; i < this.particles.length; i += step) {
      const p = this.particles[i];
      p.swayPhase += 0.014 * speedMul;
      p.x += (p.vx + Math.sin(p.swayPhase) * p.swayAmp * 0.35) * speedMul;
      p.y += p.vy * speedMul;
      p.angle += p.spin * speedMul;

      if (p.y < -20 || p.x < -30 || p.x > this.w + 30) {
        this.particles[i] = this.makeParticle(p.isPetal, false);
        continue;
      }

      const sprite = p.isPetal ? this.petalSprites[p.colorIdx] : this.orbSprites[p.colorIdx];
      if (!sprite) continue;
      const drawSize = p.isPetal ? p.r * 5.2 : p.r * 6.5;
      const half = drawSize / 2;

      ctx.save();
      ctx.globalAlpha = p.alpha * (0.78 + 0.22 * Math.sin(p.swayPhase * 1.6));
      ctx.translate(p.x, p.y);
      if (p.isPetal) ctx.rotate(p.angle);
      ctx.drawImage(sprite, -half, -half, drawSize, drawSize);
      ctx.restore();
    }

    this.raf = requestAnimationFrame((ts) => this.loop(ts));
  }
}

export const manaEngine = new ManaParticleEngine();

// ---------- 4b. Tactile LiquidBounce Click Ripple (Strict-CSP Safe) ----------
export function initClickRipple() {
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (isReducedMotion()) return;
      const btn = e.target?.closest?.('.btn-primary, .btn-soft');
      if (!btn || btn.disabled) return;
      const rect = btn.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 1.35;
      const span = document.createElement('span');
      span.className = 'lb-ripple';
      span.style.width = `${size}px`;
      span.style.height = `${size}px`;
      span.style.left = `${e.clientX - rect.left - size / 2}px`;
      span.style.top = `${e.clientY - rect.top - size / 2}px`;
      btn.appendChild(span);
      setTimeout(() => span.remove(), 460);
    },
    { passive: true }
  );
}

// ---------- 4c. In-DOM Glass Dropdown for <select.select> (Fixes WebView2 Frameless Native Popup Bug) ----------
let activeSelectEl = null;
let activeSelectCleanup = null;

export function closeCustomSelect() {
  if (activeSelectCleanup) {
    activeSelectCleanup();
    activeSelectCleanup = null;
  }
  if (activeSelectEl) {
    activeSelectEl.classList.remove('lb-select-open');
    activeSelectEl.setAttribute('aria-expanded', 'false');
    activeSelectEl = null;
  }
  document.getElementById('lb-select-menu')?.remove();
}

function openCustomSelect(sel) {
  if (!sel || sel.disabled) return;
  if (activeSelectEl === sel && document.getElementById('lb-select-menu')) {
    closeCustomSelect();
    return;
  }
  closeCustomSelect();

  const opts = Array.from(sel.options || []);
  if (!opts.length) return;

  activeSelectEl = sel;
  sel.classList.add('lb-select-open');
  sel.setAttribute('aria-expanded', 'true');

  const menu = document.createElement('div');
  menu.id = 'lb-select-menu';
  menu.className = 'lb-select-menu';
  menu.setAttribute('role', 'listbox');

  let activeIdx = Math.max(0, opts.findIndex((o) => o.selected));

  menu.innerHTML = opts
    .map(
      (o, idx) => `
      <button type="button" class="lb-select-opt ${o.selected ? 'selected' : ''} ${idx === activeIdx ? 'focused' : ''}" role="option" aria-selected="${o.selected ? 'true' : 'false'}" data-opt-idx="${idx}" ${o.disabled ? 'disabled' : ''}>
        <span class="lb-select-opt-label">${escapeHtml(o.textContent || '')}</span>
        ${o.selected ? `<span class="lb-select-opt-check">${icon('check', 13)}</span>` : ''}
      </button>`
    )
    .join('');

  document.body.appendChild(menu);

  // Position cleanly in zoomed or standard CSS coordinates, flipping upward if near bottom
  const zoom = parseFloat(document.documentElement.style.zoom) || 1;
  const r = sel.getBoundingClientRect();
  const minW = Math.max(160, r.width / zoom);
  menu.style.minWidth = `${minW.toFixed(1)}px`;
  menu.style.maxWidth = `${Math.max(minW, 340).toFixed(1)}px`;

  const mRect = menu.getBoundingClientRect();
  const mW = mRect.width / zoom;
  const mH = mRect.height / zoom;
  const vw = window.innerWidth / zoom;
  const vh = window.innerHeight / zoom;

  let left = r.left / zoom;
  if (left + mW > vw - 10) left = Math.max(10, vw - mW - 10);
  let top = r.bottom / zoom + 5;
  if (top + mH > vh - 10 && r.top / zoom - mH - 5 >= 10) {
    top = r.top / zoom - mH - 5;
  }
  menu.style.left = `${Math.max(10, left).toFixed(1)}px`;
  menu.style.top = `${Math.max(10, top).toFixed(1)}px`;

  const syncFocusHighlight = () => {
    menu.querySelectorAll('.lb-select-opt').forEach((b, i) => {
      b.classList.toggle('focused', i === activeIdx);
      if (i === activeIdx) b.scrollIntoView({ block: 'nearest' });
    });
  };

  const commitIndex = (idx) => {
    const chosen = opts[idx];
    if (!chosen || chosen.disabled) return;
    const changed = sel.value !== chosen.value;
    sel.value = chosen.value;
    closeCustomSelect();
    sel.focus();
    if (changed) {
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };

  menu.addEventListener('mousedown', (ev) => {
    // Prevent native blur before click commits
    ev.preventDefault();
  });
  menu.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-opt-idx]');
    if (!btn) return;
    commitIndex(Number(btn.dataset.optIdx));
  });
  menu.addEventListener('pointermove', (ev) => {
    const btn = ev.target?.closest?.('[data-opt-idx]');
    if (!btn) return;
    const idx = Number(btn.dataset.optIdx);
    if (idx !== activeIdx) {
      activeIdx = idx;
      syncFocusHighlight();
    }
  });

  const onOutside = (ev) => {
    if (menu.contains(ev.target) || sel.contains(ev.target)) return;
    closeCustomSelect();
  };
  const onKey = (ev) => {
    if (ev.key === 'Escape' || ev.key === 'Tab') {
      ev.preventDefault();
      closeCustomSelect();
      sel.focus();
    } else if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      activeIdx = (activeIdx + 1) % opts.length;
      syncFocusHighlight();
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      activeIdx = (activeIdx - 1 + opts.length) % opts.length;
      syncFocusHighlight();
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      commitIndex(activeIdx);
    }
  };
  const onScroll = (ev) => {
    if (ev.target === menu || menu.contains(ev.target)) return;
    closeCustomSelect();
  };
  const onResize = () => closeCustomSelect();

  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onResize, { passive: true });
  activeSelectCleanup = () => {
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onResize);
  };
}

export function initCustomSelects() {
  document.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 0) return;
      const sel = e.target?.closest?.('select.select');
      if (!sel || sel.disabled) return;
      e.preventDefault();
      sel.focus();
      openCustomSelect(sel);
    },
    true
  );

  document.addEventListener(
    'keydown',
    (e) => {
      if (document.getElementById('lb-select-menu')) return;
      const sel = e.target?.closest?.('select.select');
      if (!sel || sel.disabled) return;
      if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        openCustomSelect(sel);
      }
    },
    true
  );
}

// ---------- 5. LiquidBounce HUD Notification Stack ----------
const TOAST_ICONS = {
  success: 'check-circle',
  error: 'x-circle',
  warning: 'alert',
  info: 'info',
  gold: 'sparkles',
};

export function showToast({ kind = 'info', title = '', message = '', duration = 3800 }) {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;

  const el = document.createElement('div');
  el.className = 'toast-item';
  el.dataset.kind = kind;
  el.style.setProperty('--toast-duration', `${duration}ms`);
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');

  el.innerHTML = `
    <div class="toast-accent-bar"></div>
    <span class="toast-icon">${icon(TOAST_ICONS[kind] || 'info', 18)}</span>
    <div class="toast-body">
      ${title ? `<div class="toast-title">${escapeHtml(title)}</div>` : ''}
      ${message ? `<div class="toast-msg">${escapeHtml(message)}</div>` : ''}
    </div>
    <button class="toast-close" type="button" aria-label="Close notification">${icon('x', 14)}</button>
    <div class="toast-progress"></div>
  `;

  let timer = null;
  let remaining = duration;
  let started = Date.now();

  const dismiss = () => {
    clearTimeout(timer);
    if (el.classList.contains('leaving')) return;
    el.classList.add('leaving');
    setTimeout(() => el.remove(), isReducedMotion() ? 10 : 220);
  };

  const startTimer = () => {
    started = Date.now();
    timer = setTimeout(dismiss, remaining);
  };

  el.addEventListener('mouseenter', () => {
    clearTimeout(timer);
    remaining = Math.max(400, remaining - (Date.now() - started));
  });
  el.addEventListener('mouseleave', startTimer);
  el.querySelector('.toast-close')?.addEventListener('click', dismiss);

  stack.appendChild(el);
  while (stack.children.length > 4) {
    stack.firstElementChild?.remove();
  }
  startTimer();
}

// ---------- 6. Glowing Slider Track Fill & Numeric Gauge Tweener ----------
export function syncSliderFill(inputEl) {
  if (!inputEl) return;
  const min = Number(inputEl.min || 0);
  const max = Number(inputEl.max || 100);
  const val = Number(inputEl.value || 0);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  inputEl.style.setProperty('--fill', `${Math.max(0, Math.min(100, pct))}%`);
}

export function syncAllSliders(root = document) {
  root.querySelectorAll('.lb-slider').forEach(syncSliderFill);
}

const tweenHandles = new WeakMap();
export function tweenNumber(el, targetValue, formatter = (v) => `${Math.round(v)}%`) {
  if (!el) return;
  const from = Number(el.dataset.numVal ?? targetValue);
  el.dataset.numVal = String(targetValue);
  if (isReducedMotion() || Math.abs(targetValue - from) < 0.2) {
    el.textContent = formatter(targetValue);
    return;
  }
  const prevRaf = tweenHandles.get(el);
  if (prevRaf) cancelAnimationFrame(prevRaf);

  const start = performance.now();
  const dur = 360;
  const step = (now) => {
    const p = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = formatter(from + (targetValue - from) * eased);
    if (p < 1) {
      tweenHandles.set(el, requestAnimationFrame(step));
    }
  };
  tweenHandles.set(el, requestAnimationFrame(step));
}
