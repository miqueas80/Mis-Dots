/**
 * voice-call.js — Llamada de voz en tiempo real con limpieza segura al cerrar (incluye Esc)
 * y pausa automática de reconocimiento durante TTS para evitar bucles de eco.
 */

import { $, getActiveDot, getActiveThread, getDotAvatar, isActiveThreadBusy } from './state.js';

let recognition = null;
let callTimerInt = null;
let callSeconds = 0;
let voiceMuted = false;
let isSpeaking = false;
let sendMessageFn = null;

function stripInternalForSpeech(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' Código generado en pantalla. ')
    .replace(/\[\[[A-Z_]+:?[\s\S]*?\]\]/gi, '')
    .replace(/[*#_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function resumeRecognitionIfActive() {
  const modal = $('voiceCallModal');
  if (!modal?.open || voiceMuted || isSpeaking || !recognition) return;
  try { recognition.start(); } catch {}
}

export function openVoiceCallModal() {
  const dot = getActiveDot();
  const modal = $('voiceCallModal');
  if (!modal) return;

  endVoiceCall(false);
  voiceMuted = false;
  isSpeaking = false;
  callSeconds = 0;

  $('voiceDotName').textContent = dot.name;
  const voiceImg = $('voiceOrbImg');
  if (voiceImg) {
    voiceImg.src = getDotAvatar(dot);
    voiceImg.alt = dot.name;
  }
  $('voiceOrbRing').style.background = `${dot.color}22`;
  $('voiceOrbRing').style.borderColor = `${dot.color}77`;
  $('btnToggleMic').style.opacity = '1';
  $('callTimer').textContent = '00:00';
  $('voiceCallStatus').textContent = 'Escuchando tu voz…';
  $('voiceLiveTranscript').textContent = 'Hablá con naturalidad; cuando hagas una pausa, tu Dot responderá en voz alta.';

  if (!modal.open) modal.showModal();

  callTimerInt = setInterval(() => {
    callSeconds++;
    const m = String(Math.floor(callSeconds / 60)).padStart(2, '0');
    const s = String(callSeconds % 60).padStart(2, '0');
    if ($('callTimer')) $('callTimer').textContent = `${m}:${s}`;
  }, 1000);

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    $('voiceCallStatus').textContent = 'Tu navegador no soporta reconocimiento de voz';
    return;
  }

  recognition = new SR();
  recognition.lang = 'es-AR';
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.onresult = async e => {
    if (isSpeaking || voiceMuted) return;
    let finalTxt = '';
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) finalTxt += e.results[i][0].transcript;
      else interim += e.results[i][0].transcript;
    }
    $('voiceLiveTranscript').textContent = finalTxt || interim || 'Escuchando…';
    if (finalTxt.trim() && !isActiveThreadBusy() && typeof sendMessageFn === 'function') {
      $('voiceCallStatus').textContent = 'Pensando…';
      await sendMessageFn(finalTxt.trim());
      if (!modal.open) return;
      const lastBot = [...getActiveThread().messages].reverse().find(m => m.role === 'assistant');
      const spoken = lastBot ? stripInternalForSpeech(lastBot.content) : '';
      if (spoken && 'speechSynthesis' in window) {
        isSpeaking = true;
        try { recognition?.stop(); } catch {}
        $('voiceCallStatus').textContent = 'Hablando…';
        const u = new SpeechSynthesisUtterance(spoken);
        u.lang = 'es-AR';
        const finishSpeech = () => {
          isSpeaking = false;
          if (modal.open) {
            $('voiceCallStatus').textContent = voiceMuted ? 'Micrófono silenciado' : 'Escuchando tu voz…';
            resumeRecognitionIfActive();
          }
        };
        u.onend = finishSpeech;
        u.onerror = finishSpeech;
        speechSynthesis.speak(u);
      } else {
        $('voiceCallStatus').textContent = voiceMuted ? 'Micrófono silenciado' : 'Escuchando tu voz…';
      }
    }
  };
  recognition.onend = () => {
    if (modal.open && !voiceMuted && !isSpeaking) {
      setTimeout(resumeRecognitionIfActive, 250);
    }
  };
  try { recognition.start(); } catch {}
}

export function toggleVoiceMute() {
  voiceMuted = !voiceMuted;
  if ($('btnToggleMic')) $('btnToggleMic').style.opacity = voiceMuted ? '0.4' : '1';
  if ($('voiceCallStatus') && !isSpeaking) {
    $('voiceCallStatus').textContent = voiceMuted ? 'Micrófono silenciado' : 'Escuchando tu voz…';
  }
  if (recognition) {
    try {
      if (voiceMuted) recognition.stop();
      else if (!isSpeaking) recognition.start();
    } catch {}
  }
}

export function endVoiceCall(closeModal = true) {
  clearInterval(callTimerInt);
  callTimerInt = null;
  isSpeaking = false;
  if (recognition) {
    recognition.onend = null;
    recognition.onresult = null;
    try { recognition.stop(); } catch {}
    recognition = null;
  }
  if ('speechSynthesis' in window) {
    try { speechSynthesis.cancel(); } catch {}
  }
  const modal = $('voiceCallModal');
  if (closeModal && modal?.open) modal.close();
}

export function initVoiceCallListeners({ sendMessage }) {
  sendMessageFn = sendMessage;
  const modal = $('voiceCallModal');
  if (modal) {
    modal.addEventListener('close', () => endVoiceCall(false));
  }
}
