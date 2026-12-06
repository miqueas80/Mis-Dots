/**
 * dot-avatar.js — Generador procedural de avatares personalizados para Dots (SVG data-URI)
 * sincronizado con los rasgos 3D en Casa 3D (forma, color, ojos y accesorios).
 */

export const AVATAR_SHAPES = Object.freeze([
  { id: 'orb', label: 'Esfera' },
  { id: 'blob', label: 'Gota' },
  { id: 'squircle', label: 'Cubo suave' },
  { id: 'star', label: 'Estrella' }
]);

export const AVATAR_EYES = Object.freeze([
  { id: 'classic', label: 'Clásicos' },
  { id: 'happy', label: 'Alegres' },
  { id: 'focused', label: 'Enfocados' },
  { id: 'sparkle', label: 'Brillantes' }
]);

export const AVATAR_ACCESSORIES = Object.freeze([
  { id: 'none', label: 'Sin accesorio' },
  { id: 'glasses', label: 'Lentes' },
  { id: 'hardhat', label: 'Casco Dev' },
  { id: 'cap', label: 'Gorra Scout' },
  { id: 'headphones', label: 'Auriculares' },
  { id: 'crown', label: 'Corona' }
]);

export function sanitizeHandle(raw, fallback = 'dot') {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return cleaned || fallback;
}

export function defaultAppearanceForDot(dot) {
  const role = String(dot?.role || '').toLowerCase();
  const base = dot?.appearance && typeof dot.appearance === 'object' ? dot.appearance : {};
  let defaultAcc = 'none';
  if (/ingenier|dev|builder|arquitect/.test(role)) defaultAcc = 'hardhat';
  else if (/investig|scout|analista/.test(role)) defaultAcc = 'cap';
  else if (/orquest|ejecutiv|lider/.test(role)) defaultAcc = 'headphones';

  return {
    shape: AVATAR_SHAPES.some(s => s.id === base.shape) ? base.shape : 'orb',
    eyes: AVATAR_EYES.some(e => e.id === base.eyes) ? base.eyes : 'classic',
    accessory: AVATAR_ACCESSORIES.some(a => a.id === base.accessory) ? base.accessory : defaultAcc
  };
}

function safeHex(hex, fallback = '#f97316') {
  return /^#[0-9a-f]{6}$/i.test(String(hex || '')) ? hex : fallback;
}

function shadeHex(hex, factor) {
  const clean = safeHex(hex).slice(1);
  const r = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function tintHex(hex, amount = 0.45) {
  const clean = safeHex(hex).slice(1);
  const mix = c => Math.min(255, Math.round(c + (255 - c) * amount));
  const r = mix(parseInt(clean.slice(0, 2), 16));
  const g = mix(parseInt(clean.slice(2, 4), 16));
  const b = mix(parseInt(clean.slice(4, 6), 16));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export function buildDotAvatarSvg(dot) {
  const color = safeHex(dot?.color);
  const dark = shadeHex(color, 0.72);
  const light = tintHex(color, 0.42);
  const { shape, eyes, accessory } = defaultAppearanceForDot(dot);

  let bodySvg = '';
  if (shape === 'squircle') {
    bodySvg = `<rect x="20" y="28" width="88" height="84" rx="30" fill="url(#g)" stroke="${dark}" stroke-width="3"/>`;
  } else if (shape === 'blob') {
    bodySvg = `<path d="M64 24 C90 24 108 48 106 76 C104 102 88 112 64 112 C40 112 24 102 22 76 C20 48 38 24 64 24 Z" fill="url(#g)" stroke="${dark}" stroke-width="3"/>`;
  } else if (shape === 'star') {
    bodySvg = `<path d="M64 22 L77 44 L103 48 L85 68 L89 96 L64 84 L39 96 L43 68 L25 48 L51 44 Z" stroke-linejoin="round" fill="url(#g)" stroke="${dark}" stroke-width="6"/>`;
  } else {
    bodySvg = `<ellipse cx="64" cy="70" rx="43" ry="41" fill="url(#g)" stroke="${dark}" stroke-width="3"/>`;
  }

  let eyesSvg = '';
  if (eyes === 'happy') {
    eyesSvg = `
      <path d="M41 64 Q49 54 57 64" fill="none" stroke="#172033" stroke-width="4.5" stroke-linecap="round"/>
      <path d="M71 64 Q79 54 87 64" fill="none" stroke="#172033" stroke-width="4.5" stroke-linecap="round"/>`;
  } else if (eyes === 'focused') {
    eyesSvg = `
      <ellipse cx="49" cy="64" rx="8.5" ry="7.5" fill="#fff"/>
      <ellipse cx="79" cy="64" rx="8.5" ry="7.5" fill="#fff"/>
      <circle cx="50" cy="65" r="4.5" fill="#172033"/>
      <circle cx="80" cy="65" r="4.5" fill="#172033"/>
      <path d="M39 55 L58 59 M89 55 L70 59" stroke="#172033" stroke-width="3.2" stroke-linecap="round"/>`;
  } else if (eyes === 'sparkle') {
    eyesSvg = `
      <circle cx="49" cy="64" r="9.5" fill="#172033"/>
      <circle cx="79" cy="64" r="9.5" fill="#172033"/>
      <circle cx="46" cy="60" r="3.4" fill="#fff"/>
      <circle cx="76" cy="60" r="3.4" fill="#fff"/>
      <circle cx="52" cy="68" r="1.8" fill="#a78bfa"/>
      <circle cx="82" cy="68" r="1.8" fill="#a78bfa"/>`;
  } else {
    eyesSvg = `
      <ellipse cx="49" cy="63" rx="8.5" ry="9.5" fill="#fff"/>
      <ellipse cx="79" cy="63" rx="8.5" ry="9.5" fill="#fff"/>
      <circle cx="50" cy="64" r="4.8" fill="#172033"/>
      <circle cx="80" cy="64" r="4.8" fill="#172033"/>
      <circle cx="52" cy="61.5" r="1.9" fill="#fff"/>
      <circle cx="82" cy="61.5" r="1.9" fill="#fff"/>`;
  }

  let accSvg = '';
  if (accessory === 'glasses') {
    accSvg = `
      <g stroke="#0f172a" stroke-width="3.2" fill="rgba(255,255,255,0.22)">
        <rect x="36" y="54" width="24" height="18" rx="6"/>
        <rect x="68" y="54" width="24" height="18" rx="6"/>
        <line x1="60" y1="63" x2="68" y2="63"/>
      </g>`;
  } else if (accessory === 'hardhat') {
    accSvg = `
      <path d="M32 39 C34 19 94 19 96 39 Z" fill="#f5b301" stroke="#b45309" stroke-width="2.5"/>
      <rect x="26" y="36" width="76" height="8" rx="4" fill="#fbbf24" stroke="#b45309" stroke-width="2"/>
      <rect x="59" y="22" width="10" height="14" rx="3" fill="#fef08a"/>`;
  } else if (accessory === 'cap') {
    accSvg = `
      <path d="M34 39 C37 22 91 22 94 39 Z" fill="#1f6f5c" stroke="#115e59" stroke-width="2.5"/>
      <path d="M32 38 Q78 34 106 43 Q78 46 32 42 Z" fill="#15584a"/>`;
  } else if (accessory === 'headphones') {
    accSvg = `
      <path d="M24 64 C24 22 104 22 104 64" fill="none" stroke="#334155" stroke-width="6" stroke-linecap="round"/>
      <rect x="16" y="54" width="13" height="24" rx="6" fill="#6366f1" stroke="#1e293b" stroke-width="2"/>
      <rect x="99" y="54" width="13" height="24" rx="6" fill="#6366f1" stroke="#1e293b" stroke-width="2"/>`;
  } else if (accessory === 'crown') {
    accSvg = `
      <path d="M40 34 L45 14 L57 25 L64 11 L71 25 L83 14 L88 34 Z" fill="#facc15" stroke="#b45309" stroke-width="2.4" stroke-linejoin="round"/>
      <circle cx="64" cy="25" r="2.6" fill="#ef4444"/>`;
  }

  const antennaSvg = (accessory === 'hardhat' || accessory === 'cap' || accessory === 'crown')
    ? ''
    : `<line x1="64" y1="28" x2="64" y2="14" stroke="${dark}" stroke-width="3.5" stroke-linecap="round"/>
       <circle cx="64" cy="11" r="6" fill="${color}" stroke="#fff" stroke-width="2"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
    <defs>
      <radialGradient id="g" cx="38%" cy="30%" r="70%">
        <stop offset="0%" stop-color="${light}"/>
        <stop offset="60%" stop-color="${color}"/>
        <stop offset="100%" stop-color="${dark}"/>
      </radialGradient>
    </defs>
    ${antennaSvg}
    ${bodySvg}
    <ellipse cx="64" cy="86" rx="22" ry="15" fill="${light}" opacity="0.55"/>
    <ellipse cx="36" cy="74" rx="6" ry="3.5" fill="#ff9bb3" opacity="0.65"/>
    <ellipse cx="92" cy="74" rx="6" ry="3.5" fill="#ff9bb3" opacity="0.65"/>
    ${eyesSvg}
    <path d="M56 77 Q64 84 72 77" fill="none" stroke="#3b2233" stroke-width="3.2" stroke-linecap="round"/>
    ${accSvg}
  </svg>`;
}

export function buildDotAvatarDataUri(dot) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(buildDotAvatarSvg(dot))}`;
}
