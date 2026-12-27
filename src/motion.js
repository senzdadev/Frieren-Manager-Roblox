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

export function isReducedMotion() {
  return motionConfig.reducedMotion || motionConfig.style === 'off' || REDUCED_MQ.matches;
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

export function applyStaggerCascade(container) {
  if (!container || isReducedMotion()) return;
  const items = container.querySelectorAll('.stagger-item');
  items.forEach((el, idx) => {
    const delay = Math.min(idx * 28, 280);
    el.style.setProperty('--stagger-delay', `${delay}ms`);
  });
  container.classList.remove('stagger-animate');
  container.offsetHeight;
  container.classList.add('stagger-animate');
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

// ---------- 4. 60fps Blue Moon Weed & Mana Particle Canvas ----------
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
    REDUCED_MQ.addEventListener?.('change', () => this.syncState());
    this.syncState();
  }

  setEcoPaused(paused) {
    this.ecoPaused = Boolean(paused);
    this.syncState();
  }

  setEcoThrottled(throttled) {
    this.ecoThrottled = Boolean(throttled);
  }

  refreshPalette() {
    const cs = getComputedStyle(document.documentElement);
    this.palette = [
      cs.getPropertyValue('--particle-1').trim() || '#67B8FF',
      cs.getPropertyValue('--particle-2').trim() || '#E8C374',
      cs.getPropertyValue('--particle-3').trim() || '#DCEBFF',
    ];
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

      const color = this.palette[p.colorIdx] || '#67B8FF';
      ctx.save();
      ctx.globalAlpha = p.alpha * (0.78 + 0.22 * Math.sin(p.swayPhase * 1.6));
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = p.isPetal ? 10 : 7;

      if (p.isPetal) {
        // Stylized Blue Moon Weed glowing petal
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle);
        ctx.beginPath();
        ctx.moveTo(0, -p.r * 1.4);
        ctx.quadraticCurveTo(p.r * 0.95, 0, 0, p.r * 1.4);
        ctx.quadraticCurveTo(-p.r * 0.95, 0, 0, -p.r * 1.4);
        ctx.fill();
      } else {
        // Twilight mana mote
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    this.raf = requestAnimationFrame((ts) => this.loop(ts));
  }
}

export const manaEngine = new ManaParticleEngine();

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
