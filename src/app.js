import { TranslationManager } from './translator.js';

const STORAGE_KEYS = {
  SETTINGS: 'live_interpreter_web_settings_v1',
  BACKUP: 'live_interpreter_web_backup_v1',
  PIP_SIZE: 'live_interpreter_web_pip_size_v1',
};

const defaultSettings = {
  preferredEngine: 'google', // 'google' | 'microsoft' | 'gemini'
  geminiApiKey: '',
  sttEngine: 'sherpa', // 'sherpa' | 'webspeech'
  livePartialTranslate: true,
  micBoostAgc: true,
  popupFontScale: 1.0,
};

let settings = loadSettings();
let items = [];
let nextId = 1;
let lastEnglishContext = null;

// Live session state
const state = {
  mode: 'system', // 'system' (Tab/System Audio - best on Mac/PC) | 'mic'
  isListening: false,
  isPaused: false,
  isWasmReady: false,
  isWasmMissing: false,
  wasmLoadPercent: 0,
  audioLevel: 0,
  partialEnglish: '',
  partialThai: '',
  statusMessage: 'กำลังเตรียมเอนจิน Neural Streaming...',
};

const translator = new TranslationManager(() => settings);

// Audio & Worker handles
let asrWorker = null;
let audioCtx = null;
let mediaStream = null;
let sourceNode = null;
let workletNode = null;
let silentGainNode = null;
let webSpeechRec = null;
let wakeLockSentinel = null;

// Live partial translation debounce
let partialTranslateTimer = null;
let lastLiveTranslatedPartial = '';

// Always-on-top Document Picture-in-Picture window (or fallback in-page popup)
let pipWindow = null;

// DOM Elements
const el = {
  statusText: document.getElementById('status-text'),
  wasmProgressWrap: document.getElementById('wasm-progress-wrap'),
  wasmProgressBar: document.getElementById('wasm-progress-bar'),
  meterRow: document.getElementById('meter-row'),
  audioBar: document.getElementById('audio-bar'),
  modeSysBtn: document.getElementById('mode-sys'),
  modeMicBtn: document.getElementById('mode-mic'),
  cardsList: document.getElementById('cards-list'),
  emptyHint: document.getElementById('empty-hint'),
  emptyHintDesc: document.getElementById('empty-hint-desc'),
  cardsContainer: document.getElementById('cards-container'),
  liveCard: document.getElementById('live-card'),
  liveEn: document.getElementById('live-en'),
  liveTh: document.getElementById('live-th'),
  jumpLatestBtn: document.getElementById('jump-latest-btn'),
  btnPlayPause: document.getElementById('btn-play-pause'),
  btnStopClear: document.getElementById('btn-stop-clear'),
  btnPopup: document.getElementById('btn-popup'),
  btnSummarize: document.getElementById('btn-summarize'),
  btnSaveFile: document.getElementById('btn-save-file'),
  btnCopy: document.getElementById('btn-copy'),
  btnSettings: document.getElementById('btn-settings'),
  settingsModal: document.getElementById('settings-modal'),
  summaryModal: document.getElementById('summary-modal'),
  summaryContent: document.getElementById('summary-content'),
  fallbackPopup: document.getElementById('fallback-popup'),
  toast: document.getElementById('toast'),
};

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    return raw ? { ...defaultSettings, ...JSON.parse(raw) } : { ...defaultSettings };
  } catch {
    return { ...defaultSettings };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
  } catch {}
}

function saveTranscriptBackup() {
  try {
    const completed = items.filter((it) => !it.isTranslating && it.originalText);
    localStorage.setItem(STORAGE_KEYS.BACKUP, JSON.stringify(completed));
  } catch {}
}

function restoreTranscriptBackup() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.BACKUP);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      items = parsed;
      nextId = Math.max(...items.map((i) => i.id || 0)) + 1;
      lastEnglishContext = items[items.length - 1].originalText;
      renderAllCards();
      setStatus(`กู้คืนบันทึกอัตโนมัติ (${items.length} ข้อความ)`);
    }
  } catch {}
}

let toastTimeout = null;
function showToast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => el.toast.classList.add('hidden'), 2600);
}

function setStatus(msg) {
  state.statusMessage = msg;
  el.statusText.textContent = msg;
  syncPopupView();
}

// Initialize Sherpa-ONNX WASM Web Worker
function initAsrWorker() {
  try {
    asrWorker = new Worker('./asr-worker.js');
    asrWorker.onmessage = (e) => {
      const msg = e.data || {};
      switch (msg.type) {
        case 'loading':
          state.wasmLoadPercent = msg.percent || 0;
          el.wasmProgressWrap.classList.remove('hidden');
          el.wasmProgressBar.style.width = `${state.wasmLoadPercent}%`;
          setStatus(msg.message);
          break;

        case 'ready':
          state.isWasmReady = true;
          state.isWasmMissing = false;
          el.wasmProgressWrap.classList.add('hidden');
          setStatus(msg.message);
          break;

        case 'wasm_missing':
          state.isWasmReady = false;
          state.isWasmMissing = true;
          el.wasmProgressWrap.classList.add('hidden');
          // Auto-fallback to Chrome Web Speech if testing raw src/ without compiled WASM
          if ('webkitSpeechRecognition' in window || 'SpeechRecognition' in window) {
            settings.sttEngine = 'webspeech';
            setStatus('โหมดทดสอบ Local (ใช้ Chrome Web Speech ชั่วคราว • เมื่อบิลด์ขึ้น GitHub Pages จะเปิด Sherpa-ONNX อัตโนมัติ)');
          } else {
            setStatus(msg.message);
          }
          break;

        case 'partial':
          handlePartialText(msg.text || '');
          break;

        case 'final':
          handleFinalSentence(msg.text || '');
          break;

        case 'error':
          el.wasmProgressWrap.classList.add('hidden');
          setStatus(msg.message || 'เกิดข้อผิดพลาดใน WASM Worker');
          break;
      }
    };
    asrWorker.postMessage({ type: 'init' });
  } catch (err) {
    setStatus('ไม่สามารถสร้าง Web Worker ได้: ' + err.message);
  }
}

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && !wakeLockSentinel) {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => {
        wakeLockSentinel = null;
      });
    }
  } catch {}
}

function releaseWakeLock() {
  if (wakeLockSentinel) {
    wakeLockSentinel.release().catch(() => {});
    wakeLockSentinel = null;
  }
}

// Start Audio Capture (Tab/System Audio via getDisplayMedia OR Microphone via getUserMedia)
async function startListeningSession() {
  if (state.mode === 'mic' && (settings.sttEngine === 'webspeech' || state.isWasmMissing)) {
    startChromeWebSpeechMic();
    return;
  }

  if (!state.isWasmReady) {
    if (state.isWasmMissing) {
      showToast('โหมดดักเสียงแท็บต้องเปิดผ่านลิงก์ GitHub Pages ที่คอมไพล์ Sherpa-ONNX WASM แล้ว');
    } else {
      showToast('กรุณารอโมเดล Neural ASR โหลดอีกสักครู่...');
    }
    return;
  }

  try {
    await stopAudioPipelineOnly();

    if (state.mode === 'system') {
      setStatus('กรุณาเลือกแท็บประชุม / YouTube และติ๊ก "แชร์เสียงของแท็บ (Share tab audio)"...');
      // Chrome/Edge require video:true in getDisplayMedia to allow audio capture
      mediaStream = await navigator.mediaDevices.getDisplayMedia({
        video: { width: 2, height: 2, frameRate: 1 },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });

      const audioTracks = mediaStream.getAudioTracks();
      if (!audioTracks || audioTracks.length === 0) {
        stopAudioPipelineOnly();
        showToast('ไม่พบสัญญาณเสียง! กรุณาติ๊กช่อง "แชร์เสียงของแท็บ (Share tab audio)" ตอนเลือกหน้าต่าง');
        setStatus('ไม่ได้ติ๊กแชร์เสียงแท็บ — กด ▶ ลองใหม่อีกครั้ง');
        return;
      }

      audioTracks[0].addEventListener('ended', () => {
        stopSession(false);
      });
    } else {
      setStatus('กำลังเปิดไมโครโฟน...');
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    }

    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    await audioCtx.audioWorklet.addModule('./audio-worklet.js');

    sourceNode = audioCtx.createMediaStreamSource(mediaStream);
    workletNode = new AudioWorkletNode(audioCtx, 'interpreter-audio-processor');
    workletNode.port.postMessage({
      enableAgc: state.mode === 'mic' && settings.micBoostAgc,
      isPaused: false,
      reset: true,
    });

    workletNode.port.onmessage = (e) => {
      const data = e.data;
      if (!data || data.type !== 'audio') return;
      state.audioLevel = 0.45 * data.level + 0.55 * state.audioLevel;
      el.audioBar.style.width = `${Math.max(3, Math.round(state.audioLevel * 100))}%`;

      if (!state.isPaused && asrWorker) {
        asrWorker.postMessage({ type: 'audio', samples: data.samples }, [data.samples.buffer]);
      }
    };

    // Connect through a 0-gain node so AudioWorklet stays active without echoing back to speakers
    silentGainNode = audioCtx.createGain();
    silentGainNode.gain.value = 0;
    sourceNode.connect(workletNode);
    workletNode.connect(silentGainNode);
    silentGainNode.connect(audioCtx.destination);

    asrWorker.postMessage({ type: 'reset' });
    state.isListening = true;
    state.isPaused = false;
    await requestWakeLock();
    updateControlButtons();
    setStatus(
      state.mode === 'system'
        ? 'กำลังแปลเสียงแท็บ/ระบบ (Meet / Teams / YouTube) • Sherpa-ONNX ไร้เสียงบี๊บ'
        : 'กำลังฟังไมโครโฟน • Sherpa-ONNX Neural Streaming'
    );
  } catch (err) {
    await stopAudioPipelineOnly();
    if (err && err.name === 'NotAllowedError') {
      setStatus('ยกเลิกการแชร์เสียง');
    } else {
      setStatus('เริ่มรับเสียงไม่สำเร็จ: ' + (err?.message || err));
    }
  }
}

function startChromeWebSpeechMic() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    showToast('เบราว์เซอร์นี้ไม่รองรับ Web Speech API กรุณาใช้ Chrome หรือ Edge');
    return;
  }

  stopAudioPipelineOnly();
  state.isListening = true;
  state.isPaused = false;
  requestWakeLock();
  updateControlButtons();
  setStatus('กำลังฟังไมค์ (Chrome Web Speech • 0 MB)');

  const launchRec = () => {
    if (!state.isListening || state.isPaused) return;
    const rec = new SpeechRec();
    webSpeechRec = rec;
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = true;

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0].transcript.trim();
        if (event.results[i].isFinal) {
          handleFinalSentence(transcript);
        } else {
          interim += (interim ? ' ' : '') + transcript;
        }
      }
      handlePartialText(interim);
    };

    rec.onerror = () => {};
    rec.onend = () => {
      if (state.isListening && !state.isPaused) {
        setTimeout(launchRec, 150);
      }
    };
    try {
      rec.start();
    } catch {}
  };

  launchRec();
}

function togglePauseOrStart() {
  if (!state.isListening) {
    startListeningSession();
    return;
  }

  if (state.isPaused) {
    state.isPaused = false;
    if (workletNode) {
      workletNode.port.postMessage({ isPaused: false });
    } else if (settings.sttEngine === 'webspeech' || state.isWasmMissing) {
      startChromeWebSpeechMic();
    }
    setStatus(
      state.mode === 'system'
        ? 'กำลังแปลเสียงแท็บ/ระบบ • Sherpa-ONNX'
        : 'กำลังฟังไมโครโฟน'
    );
  } else {
    state.isPaused = true;
    state.audioLevel = 0;
    el.audioBar.style.width = '3%';
    if (workletNode) {
      workletNode.port.postMessage({ isPaused: true });
    }
    if (asrWorker) {
      asrWorker.postMessage({ type: 'flush' });
    }
    if (webSpeechRec) {
      try { webSpeechRec.stop(); } catch {}
      webSpeechRec = null;
    }
    setStatus('หยุดชั่วคราว');
  }
  updateControlButtons();
}

async function stopAudioPipelineOnly() {
  if (webSpeechRec) {
    try { webSpeechRec.onend = null; webSpeechRec.stop(); } catch {}
    webSpeechRec = null;
  }
  if (workletNode) {
    try { workletNode.disconnect(); } catch {}
    workletNode = null;
  }
  if (sourceNode) {
    try { sourceNode.disconnect(); } catch {}
    sourceNode = null;
  }
  if (silentGainNode) {
    try { silentGainNode.disconnect(); } catch {}
    silentGainNode = null;
  }
  if (audioCtx) {
    try { await audioCtx.close(); } catch {}
    audioCtx = null;
  }
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => {
      try { t.stop(); } catch {}
    });
    mediaStream = null;
  }
}

async function stopSession(clearHistory = false) {
  clearTimeout(partialTranslateTimer);
  if (!clearHistory && asrWorker && state.isListening) {
    asrWorker.postMessage({ type: 'flush' });
  }
  await stopAudioPipelineOnly();
  releaseWakeLock();

  state.isListening = false;
  state.isPaused = false;
  state.audioLevel = 0;
  state.partialEnglish = '';
  state.partialThai = '';

  if (asrWorker) {
    asrWorker.postMessage({ type: 'reset' });
  }

  if (clearHistory) {
    items = [];
    lastEnglishContext = null;
    lastLiveTranslatedPartial = '';
    try { localStorage.removeItem(STORAGE_KEYS.BACKUP); } catch {}
    renderAllCards();
    setStatus('ล้างข้อความและหยุดแล้ว');
  } else {
    setStatus('หยุดการฟังแล้ว');
  }

  renderLivePartial();
  updateControlButtons();
}

function handlePartialText(partial) {
  state.partialEnglish = partial;
  if (!partial) {
    state.partialThai = '';
    lastLiveTranslatedPartial = '';
  }
  renderLivePartial();

  clearTimeout(partialTranslateTimer);
  if (!partial || !settings.livePartialTranslate) return;

  const delta = Math.abs(partial.length - lastLiveTranslatedPartial.length);
  if (partial.length < 4 || (lastLiveTranslatedPartial && delta < 8)) return;

  partialTranslateTimer = setTimeout(async () => {
    const res = await translator.translate(partial, null, true);
    if (res.engineUsed !== 'Error' && state.partialEnglish === partial && res.translatedText) {
      lastLiveTranslatedPartial = partial;
      state.partialThai = res.translatedText;
      renderLivePartial();
    }
  }, 1150);
}

async function handleFinalSentence(sentence) {
  const clean = (sentence || '').trim();
  if (!clean) return;

  const id = nextId++;
  const prevCtx = lastEnglishContext;
  lastEnglishContext = clean;

  const newItem = {
    id,
    originalText: clean,
    translatedText: 'กำลังแปล...',
    engineUsed: '',
    isTranslating: true,
    timestampMs: Date.now(),
  };
  items.push(newItem);
  appendOrUpdateCardDom(newItem);
  syncPopupView();

  const res = await translator.translate(clean, prevCtx, false);
  const target = items.find((it) => it.id === id);
  if (target) {
    target.translatedText = res.translatedText;
    target.engineUsed = res.engineUsed;
    target.isTranslating = false;
    appendOrUpdateCardDom(target);
  }

  saveTranscriptBackup();
  syncPopupView();
}

// Smart Auto-Scroll helper for main list
function isMainNearBottom() {
  const c = el.cardsList;
  return c.scrollHeight - (c.scrollTop + c.clientHeight) <= 110;
}

function scrollMainToBottom() {
  el.cardsList.scrollTo({ top: el.cardsList.scrollHeight, behavior: 'smooth' });
}

function renderAllCards() {
  el.cardsContainer.innerHTML = '';
  for (const item of items) {
    appendOrUpdateCardDom(item, false);
  }
  updateEmptyState();
  syncPopupView();
}

function appendOrUpdateCardDom(item, autoScroll = true) {
  const wasNear = isMainNearBottom();
  updateEmptyState();

  let card = document.getElementById(`card-${item.id}`);
  if (!card) {
    card = document.createElement('div');
    card.id = `card-${item.id}`;
    card.className =
      'bg-white rounded-[20px] px-5 py-4 shadow-sm border border-gray-100 flex items-center gap-3 transition';
    card.innerHTML = `
      <div class="flex-1 min-w-0">
        <div class="card-en text-sm text-gray-600 leading-relaxed"></div>
        <div class="card-th text-lg font-medium leading-relaxed mt-1"></div>
        <div class="card-meta text-[11px] text-gray-400 mt-1"></div>
      </div>
      <button class="card-tts w-10 h-10 rounded-full flex items-center justify-center shrink-0 hover:opacity-80 transition"
              style="background:#EFF6FF; color:#1A56DB;" title="ฟังเสียงอ่านภาษาไทย">
        🔊
      </button>
    `;
    card.querySelector('.card-tts').addEventListener('click', () => {
      if (!item.isTranslating && item.translatedText) {
        speakThai(item.translatedText);
      }
    });
    el.cardsContainer.appendChild(card);
  }

  card.querySelector('.card-en').textContent = item.originalText;
  const thEl = card.querySelector('.card-th');
  thEl.textContent = item.translatedText;
  thEl.style.color = item.isTranslating ? '#93C5FD' : '#1A56DB';

  const timeStr = new Date(item.timestampMs).toLocaleTimeString('th-TH', { hour12: false });
  card.querySelector('.card-meta').textContent = item.engineUsed
    ? `${timeStr} • ${item.engineUsed}`
    : timeStr;

  if (autoScroll && wasNear) {
    scrollMainToBottom();
  }
}

function renderLivePartial() {
  const wasNear = isMainNearBottom();
  updateEmptyState();

  if (state.partialEnglish || state.isListening) {
    el.liveCard.classList.remove('hidden');
    el.liveEn.textContent = state.partialEnglish
      ? state.partialEnglish
      : state.isPaused
      ? 'หยุดฟังชั่วคราว'
      : 'กำลังฟังเสียงพูดภาษาอังกฤษ (ไร้เสียงบี๊บ)...';

    if (state.partialThai) {
      el.liveTh.classList.remove('hidden');
      el.liveTh.textContent = state.partialThai;
    } else {
      el.liveTh.classList.add('hidden');
    }
  } else {
    el.liveCard.classList.add('hidden');
  }

  if (wasNear && state.partialEnglish) {
    scrollMainToBottom();
  }
  syncPopupView();
}

function updateEmptyState() {
  const showEmpty = items.length === 0 && !state.partialEnglish && !state.isListening;
  el.emptyHint.classList.toggle('hidden', !showEmpty);
  el.emptyHintDesc.textContent =
    state.mode === 'system'
      ? 'เหมาะสำหรับ Mac / PC: กดปุ่ม ▶ ด้านล่าง เลือกแท็บประชุม (Google Meet, Teams, Zoom) หรือ YouTube แล้วติ๊ก "แชร์เสียงของแท็บ" (ใส่หูฟังฟังได้ 100%) และกด "Popup ลอยทับ" เพื่อเปิดหน้าต่างซับไตเติลลอยเหนือทุกโปรแกรม'
      : 'โหมดไมโครโฟนพร้อมระบบขยายเสียงพูดอัตโนมัติ (AGC): กดปุ่ม ▶ ด้านล่างเพื่อฟังเสียงในห้องประชุมแบบต่อเนื่อง 60+ นาทีไร้เสียงบี๊บ';
}

function updateControlButtons() {
  el.meterRow.classList.toggle('hidden', !(state.isListening && !state.isPaused));
  if (!state.isListening) {
    el.btnPlayPause.textContent = '▶';
    el.btnPlayPause.style.background = '#1A56DB';
  } else if (state.isPaused) {
    el.btnPlayPause.textContent = '▶';
    el.btnPlayPause.style.background = '#059669';
  } else {
    el.btnPlayPause.textContent = '⏸';
    el.btnPlayPause.style.background = '#1A56DB';
  }
  syncPopupView();
}

function speakThai(text) {
  if (!('speechSynthesis' in window)) {
    showToast('เบราว์เซอร์ไม่รองรับการอ่านออกเสียง');
    return;
  }
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = 'th-TH';
  window.speechSynthesis.speak(utter);
}

// ================= ALWAYS-ON-TOP FLOATING POPUP (Document Picture-in-Picture) =================
async function toggleFloatingPopup() {
  if (pipWindow && !pipWindow.closed) {
    pipWindow.close();
    pipWindow = null;
    updatePopupBtnState(false);
    return;
  }

  if (!el.fallbackPopup.classList.contains('hidden')) {
    el.fallbackPopup.classList.add('hidden');
    updatePopupBtnState(false);
    return;
  }

  // Native OS Always-on-top Resizable Window on Chrome / Edge (macOS, Ubuntu, Windows)
  if ('documentPictureInPicture' in window) {
    try {
      let savedSize = { width: 620, height: 280 };
      try {
        const raw = localStorage.getItem(STORAGE_KEYS.PIP_SIZE);
        if (raw) savedSize = { ...savedSize, ...JSON.parse(raw) };
      } catch {}

      pipWindow = await window.documentPictureInPicture.requestWindow({
        width: savedSize.width,
        height: savedSize.height,
      });

      setupPipDocument(pipWindow);
      updatePopupBtnState(true);

      pipWindow.addEventListener('resize', () => {
        try {
          localStorage.setItem(
            STORAGE_KEYS.PIP_SIZE,
            JSON.stringify({ width: pipWindow.innerWidth, height: pipWindow.innerHeight })
          );
        } catch {}
      });

      pipWindow.addEventListener('pagehide', () => {
        pipWindow = null;
        updatePopupBtnState(false);
      });
      return;
    } catch (err) {
      console.warn('Document PiP fallback:', err);
    }
  }

  // Fallback in-page resizable overlay (for Safari / Firefox)
  el.fallbackPopup.classList.remove('hidden');
  updatePopupBtnState(true);
  syncPopupView();
}

function updatePopupBtnState(active) {
  el.btnPopup.style.background = active ? '#1A56DB' : '#EFF6FF';
  el.btnPopup.style.color = active ? '#FFFFFF' : '#1A56DB';
  el.btnPopup.querySelector('.popup-label').textContent = active ? 'ปิด Popup' : 'Popup ลอยทับ';
}

function setupPipDocument(win) {
  const doc = win.document;
  doc.head.innerHTML = `
    <meta charset="UTF-8" />
    <title>Live Interpreter — ซับไตเติลสด</title>
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      body {
        background: #111827;
        color: #FFFFFF;
        height: 100vh;
        display: flex;
        flex-direction: column;
        padding: 10px 14px 8px;
        overflow: hidden;
      }
      .header {
        display: flex;
        align-items: center;
        gap: 6px;
        padding-bottom: 8px;
        border-bottom: 1px solid rgba(255,255,255,0.12);
      }
      .badge {
        flex: 1;
        font-size: 12px;
        font-weight: 700;
        color: #86EFAC;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .btn {
        background: rgba(255,255,255,0.15);
        color: #FFF;
        border: none;
        border-radius: 8px;
        padding: 4px 9px;
        font-size: 12px;
        cursor: pointer;
      }
      .btn:hover { background: rgba(255,255,255,0.26); }
      .scroll {
        flex: 1;
        overflow-y: auto;
        padding-top: 6px;
        padding-right: 4px;
      }
      .row {
        padding: 6px 2px;
        border-bottom: 1px solid rgba(255,255,255,0.12);
      }
      .en { color: #B8C4D4; line-height: 1.4; }
      .th { color: #FFFFFF; font-weight: 700; line-height: 1.45; margin-top: 2px; }
      .live-box {
        background: rgba(59,130,246,0.18);
        border-radius: 12px;
        padding: 8px 10px;
        margin-top: 6px;
      }
      .hint {
        font-size: 10.5px;
        color: rgba(156,163,175,0.75);
        padding-top: 5px;
      }
    </style>
  `;

  doc.body.innerHTML = `
    <div class="header">
      <div id="pip-badge" class="badge">● ซับไตเติลสด</div>
      <button id="pip-font-down" class="btn">A-</button>
      <button id="pip-font-up" class="btn">A+</button>
      <button id="pip-pause" class="btn">⏸</button>
    </div>
    <div id="pip-scroll" class="scroll">
      <div id="pip-history"></div>
      <div id="pip-live" class="live-box">
        <div id="pip-live-en" class="en">รอรับเสียงภาษาอังกฤษ...</div>
        <div id="pip-live-th" class="th">คำแปลภาษาไทยจะแสดงที่นี่</div>
      </div>
    </div>
    <div class="hint">ลากขอบหน้าต่างเพื่อปรับขนาด • เลื่อนขึ้น-ลงเพื่ออ่านข้อความย้อนหลัง</div>
  `;

  doc.getElementById('pip-font-down').onclick = () => adjustPopupFont(-0.1);
  doc.getElementById('pip-font-up').onclick = () => adjustPopupFont(0.1);
  doc.getElementById('pip-pause').onclick = () => togglePauseOrStart();

  syncPopupView();
}

function adjustPopupFont(delta) {
  settings.popupFontScale = Math.min(1.45, Math.max(0.85, settings.popupFontScale + delta));
  saveSettings();
  syncPopupView();
}

function syncPopupView() {
  const scale = settings.popupFontScale || 1.0;
  const recent = items.slice(-30);
  const modeLabel = state.mode === 'system' ? 'เสียงแท็บ/ระบบ' : 'ไมค์';
  const dot = state.audioLevel > 0.08 ? '🟢' : '●';
  const badgeText = !state.isListening
    ? `○ หยุดอยู่ (${items.length} ข้อความ)`
    : state.isPaused
    ? `⏸ หยุดชั่วคราว (${items.length})`
    : `${dot} กำลังฟัง (${modeLabel} • ${items.length})`;

  // 1. Update Always-on-top Document PiP Window if open
  if (pipWindow && !pipWindow.closed) {
    const doc = pipWindow.document;
    const scroller = doc.getElementById('pip-scroll');
    if (scroller) {
      const wasNearBottom =
        scroller.scrollHeight - (scroller.scrollTop + scroller.clientHeight) <= 64;

      doc.getElementById('pip-badge').textContent = badgeText;
      doc.getElementById('pip-pause').textContent =
        !state.isListening || state.isPaused ? '▶' : '⏸';

      const histEl = doc.getElementById('pip-history');
      histEl.innerHTML = recent
        .map(
          (it) => `
          <div class="row">
            <div class="en" style="font-size:${(13 * scale).toFixed(1)}px">${escapeHtml(it.originalText)}</div>
            <div class="th" style="font-size:${(17 * scale).toFixed(1)}px; color:${it.isTranslating ? '#93C5FD' : '#FFFFFF'}">${escapeHtml(it.translatedText)}</div>
          </div>
        `
        )
        .join('');

      const liveBox = doc.getElementById('pip-live');
      const liveEn = doc.getElementById('pip-live-en');
      const liveTh = doc.getElementById('pip-live-th');
      liveEn.style.fontSize = `${(13.5 * scale).toFixed(1)}px`;
      liveTh.style.fontSize = `${(17.5 * scale).toFixed(1)}px`;

      if (state.partialEnglish) {
        liveBox.style.display = 'block';
        liveEn.textContent = state.partialEnglish;
        liveTh.style.display = state.partialThai ? 'block' : 'none';
        liveTh.textContent = state.partialThai;
      } else if (recent.length === 0) {
        liveBox.style.display = 'block';
        liveEn.textContent = 'รอรับเสียงภาษาอังกฤษ...';
        liveTh.style.display = 'block';
        liveTh.textContent = 'คำแปลภาษาไทยจะแสดงที่นี่';
      } else {
        liveBox.style.display = 'none';
      }

      if (wasNearBottom) {
        scroller.scrollTop = scroller.scrollHeight;
      }
    }
  }

  // 2. Update Fallback in-page Popup if visible
  if (!el.fallbackPopup.classList.contains('hidden')) {
    const scroller = document.getElementById('fb-popup-scroll');
    const wasNear = scroller.scrollHeight - (scroller.scrollTop + scroller.clientHeight) <= 64;
    document.getElementById('fb-popup-badge').textContent = badgeText;
    document.getElementById('fb-popup-pause').textContent =
      !state.isListening || state.isPaused ? '▶' : '⏸';

    document.getElementById('fb-popup-history').innerHTML = recent
      .map(
        (it) => `
        <div class="py-1.5 border-b border-white/15">
          <div style="color:#B8C4D4; font-size:${(13 * scale).toFixed(1)}px">${escapeHtml(it.originalText)}</div>
          <div class="font-bold mt-0.5" style="color:${it.isTranslating ? '#93C5FD' : '#FFF'}; font-size:${(17 * scale).toFixed(1)}px">${escapeHtml(it.translatedText)}</div>
        </div>
      `
      )
      .join('');

    const fbLive = document.getElementById('fb-popup-live');
    const fbEn = document.getElementById('fb-live-en');
    const fbTh = document.getElementById('fb-live-th');
    fbEn.style.fontSize = `${(13.5 * scale).toFixed(1)}px`;
    fbTh.style.fontSize = `${(17.5 * scale).toFixed(1)}px`;

    if (state.partialEnglish || recent.length === 0) {
      fbLive.classList.remove('hidden');
      fbEn.textContent = state.partialEnglish || 'รอรับเสียงภาษาอังกฤษ...';
      fbTh.textContent = state.partialThai || (recent.length === 0 ? 'คำแปลภาษาไทยจะแสดงที่นี่' : '');
    } else {
      fbLive.classList.add('hidden');
    }

    if (wasNear) scroller.scrollTop = scroller.scrollHeight;
  }
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ================= EXPORT .TXT, COPY & GEMINI SUMMARIZER =================
function formatTranscriptTxt() {
  if (!items.length) return '';
  const nowStr = new Date().toLocaleString('th-TH');
  const lines = [
    '=== Live Interpreter Web Transcript ===',
    `Exported: ${nowStr}`,
    `Total segments: ${items.length}`,
    '=======================================',
    '',
  ];
  for (const it of items) {
    const t = new Date(it.timestampMs).toLocaleTimeString('th-TH', { hour12: false });
    lines.push(`[${t}] EN: ${it.originalText}`);
    lines.push(`           TH: ${it.translatedText}`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

function downloadTxtFile(content, prefix = 'Transcript') {
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const fname = `${prefix}_${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.txt`;
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fname;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function handleSummarizeWithGemini() {
  if (!items.length) {
    showToast('ยังไม่มีบทสนทนาให้สรุป');
    return;
  }

  const transcript = items
    .map((it) => `EN: ${it.originalText}\nTH: ${it.translatedText}`)
    .join('\n\n');

  // 1. Offline SCB 10X Typhoon 2.1 Summarization (100% Air-Gapped Mac Mode!)
  if (translator.offlineBackendAvailable && settings.preferredEngine === 'typhoon_offline') {
    el.summaryModal.classList.remove('hidden');
    el.summaryContent.textContent =
      '⏳ กำลังให้ SCB 10X Typhoon 2.1 (Offline Mac Metal GPU) สรุปประเด็นสำคัญของการประชุม...';
    try {
      const summary = await translator.summarizeMeetingOfflineTyphoon(transcript);
      el.summaryContent.textContent = summary;
    } catch (err) {
      el.summaryContent.textContent = `สรุปแบบ Offline ไม่สำเร็จ (${err.message})`;
    }
    return;
  }

  const apiKey = (settings.geminiApiKey || '').trim();
  if (apiKey) {
    el.summaryModal.classList.remove('hidden');
    el.summaryContent.textContent = '⏳ กำลังให้ Gemini 2.5 Flash สรุปประเด็นสำคัญของการประชุม...';
    try {
      const summary = await translator.summarizeMeetingWithGemini(transcript, apiKey);
      el.summaryContent.textContent = summary;
    } catch (err) {
      el.summaryContent.textContent = `สรุปไม่สำเร็จ (${err.message})`;
    }
    return;
  }

  // Zero-API-Key flow: Copy ready-to-send prompt + transcript and open Gemini Web App!
  const promptForGeminiWeb =
    'ช่วยสรุปประเด็นสำคัญ, ข้อตกลง และสิ่งที่ต้องทำต่อ (Action Items) จากบันทึกการประชุมนี้เป็นภาษาไทยให้อ่านง่าย:\n\n' +
    transcript;

  try {
    await navigator.clipboard.writeText(promptForGeminiWeb);
    showToast('คัดลอกคำสั่งสรุป + บทสนทนาแล้ว! กด Cmd+V / Ctrl+V ในหน้า Gemini ได้เลย');
  } catch {}
  window.open('https://gemini.google.com/app', '_blank', 'noopener');
}

// ================= EVENT WIRING =================
function wireEvents() {
  el.modeSysBtn.onclick = () => selectMode('system');
  el.modeMicBtn.onclick = () => selectMode('mic');
  el.btnPlayPause.onclick = () => togglePauseOrStart();
  el.btnStopClear.onclick = () => stopSession(true);
  el.btnPopup.onclick = () => toggleFloatingPopup();
  el.btnSummarize.onclick = () => handleSummarizeWithGemini();

  el.btnSaveFile.onclick = () => {
    const txt = formatTranscriptTxt();
    if (!txt) return showToast('ยังไม่มีบทสนทนาให้บันทึก');
    downloadTxtFile(txt, 'Transcript');
    showToast('ดาวน์โหลดไฟล์ .txt เรียบร้อยแล้ว');
  };

  el.btnCopy.onclick = async () => {
    if (!items.length) return showToast('ยังไม่มีข้อความให้คัดลอก');
    const plain = items.map((it) => `EN: ${it.originalText}\nTH: ${it.translatedText}`).join('\n\n');
    await navigator.clipboard.writeText(plain);
    showToast('คัดลอกบทสนทนาทั้งหมดแล้ว');
  };

  el.cardsList.addEventListener('scroll', () => {
    el.jumpLatestBtn.classList.toggle('hidden', isMainNearBottom() || items.length === 0);
  });
  el.jumpLatestBtn.onclick = () => scrollMainToBottom();

  // Settings Modal
  el.btnSettings.onclick = () => openSettingsModal();
  document.getElementById('settings-cancel').onclick = () => el.settingsModal.classList.add('hidden');
  document.getElementById('settings-save').onclick = () => saveSettingsFromModal();

  // Summary Modal
  document.getElementById('summary-close').onclick = () => el.summaryModal.classList.add('hidden');
  document.getElementById('summary-copy').onclick = async () => {
    await navigator.clipboard.writeText(el.summaryContent.textContent);
    showToast('คัดลอกผลสรุปแล้ว');
  };
  document.getElementById('summary-save').onclick = () => {
    downloadTxtFile(el.summaryContent.textContent, 'MeetingSummary');
  };

  // Fallback In-Page Popup controls & drag/resize
  document.getElementById('fb-font-down').onclick = () => adjustPopupFont(-0.1);
  document.getElementById('fb-font-up').onclick = () => adjustPopupFont(0.1);
  document.getElementById('fb-popup-pause').onclick = () => togglePauseOrStart();
  document.getElementById('fb-popup-close').onclick = () => toggleFloatingPopup();
  setupFallbackPopupDragResize();
}

function selectMode(newMode) {
  if (state.mode === newMode) return;
  if (state.isListening) {
    stopSession(false);
  }
  state.mode = newMode;

  const activeCls = 'py-2 px-3 rounded-lg text-xs font-semibold bg-white shadow-sm flex items-center justify-center gap-1.5 text-[#1A56DB]';
  const idleCls = 'py-2 px-3 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 text-gray-500';

  if (newMode === 'system') {
    el.modeSysBtn.className = activeCls;
    el.modeMicBtn.className = idleCls;
    setStatus('โหมดเสียงแท็บ/ระบบพร้อมใช้งาน — กด ▶ เพื่อเลือกแท็บประชุมหรือ YouTube');
  } else {
    el.modeMicBtn.className = activeCls;
    el.modeSysBtn.className = idleCls;
    setStatus('โหมดไมโครโฟนพร้อมใช้งาน');
  }
  updateEmptyState();
}

function openSettingsModal() {
  document.querySelectorAll('input[name="engine"]').forEach((r) => {
    r.checked = r.value === settings.preferredEngine;
  });
  document.querySelectorAll('input[name="stt-engine"]').forEach((r) => {
    r.checked = r.value === settings.sttEngine;
  });
  document.getElementById('input-gemini-key').value = settings.geminiApiKey || '';
  document.getElementById('chk-mic-boost').checked = !!settings.micBoostAgc;
  document.getElementById('chk-live-partial').checked = !!settings.livePartialTranslate;
  el.settingsModal.classList.remove('hidden');
}

function saveSettingsFromModal() {
  const eng = document.querySelector('input[name="engine"]:checked')?.value || 'google';
  const stt = document.querySelector('input[name="stt-engine"]:checked')?.value || 'sherpa';
  settings.preferredEngine = eng;
  settings.sttEngine = stt;
  settings.geminiApiKey = document.getElementById('input-gemini-key').value.trim();
  settings.micBoostAgc = document.getElementById('chk-mic-boost').checked;
  settings.livePartialTranslate = document.getElementById('chk-live-partial').checked;
  saveSettings();

  if (workletNode) {
    workletNode.port.postMessage({
      enableAgc: state.mode === 'mic' && settings.micBoostAgc,
    });
  }
  el.settingsModal.classList.add('hidden');
  showToast('บันทึกการตั้งค่าแล้ว');
}

function setupFallbackPopupDragResize() {
  const popup = el.fallbackPopup;
  const header = document.getElementById('fb-popup-header');
  const grip = document.getElementById('fb-popup-grip');
  let dragMode = null, sx = 0, sy = 0, il = 0, it = 0, iw = 0, ih = 0;

  header.addEventListener('pointerdown', (e) => {
    if (e.target.tagName === 'BUTTON') return;
    dragMode = 'move';
    sx = e.clientX; sy = e.clientY;
    il = popup.offsetLeft; it = popup.offsetTop;
    header.setPointerCapture(e.pointerId);
  });

  grip.addEventListener('pointerdown', (e) => {
    dragMode = 'resize';
    sx = e.clientX; sy = e.clientY;
    iw = popup.offsetWidth; ih = popup.offsetHeight;
    grip.setPointerCapture(e.pointerId);
    e.stopPropagation();
  });

  window.addEventListener('pointermove', (e) => {
    if (!dragMode) return;
    if (dragMode === 'move') {
      popup.style.left = `${Math.max(8, il + (e.clientX - sx))}px`;
      popup.style.top = `${Math.max(8, it + (e.clientY - sy))}px`;
    } else if (dragMode === 'resize') {
      popup.style.width = `${Math.max(280, iw + (e.clientX - sx))}px`;
      popup.style.height = `${Math.max(140, ih + (e.clientY - sy))}px`;
    }
  });
  window.addEventListener('pointerup', () => { dragMode = null; });
}

async function probeLocalOfflineBundle() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    const resp = await fetch('./api/health', { signal: ctrl.signal });
    clearTimeout(timer);
    if (!resp.ok) return;

    const data = await resp.json();
    if (data && data.offlineBundle) {
      const label = data.modelLabel || 'Typhoon 2.1 (Offline Mac GPU)';
      translator.setOfflineBackendStatus(true, label);
      settings.preferredEngine = 'typhoon_offline';
      saveSettings();

      const badge = document.getElementById('version-badge');
      if (badge) {
        badge.textContent = 'Offline Mac • Typhoon 2.1';
        badge.style.background = '#F5F3FF';
        badge.style.color = '#6D28D9';
      }

      if (!data.llamaReady) {
        setStatus('กำลังโหลดโมเดล SCB 10X Typhoon 2.1 เข้าชิป Metal GPU บน Mac (~2–4 วินาที)...');
        pollLlamaReady();
      } else {
        setStatus(`พร้อมใช้งาน 100% Offline (Sherpa-ONNX + ${label})`);
      }
    }
  } catch {
    // Running as Serverless Static GitHub Pages (no local run.py server) -> hide offline radio option if unused
    const row = document.getElementById('typhoon-option-row');
    if (row && settings.preferredEngine !== 'typhoon_offline') {
      row.classList.add('hidden');
    }
  }
}

function pollLlamaReady() {
  const interval = setInterval(async () => {
    try {
      const r = await fetch('./api/health');
      if (!r.ok) return;
      const d = await r.json();
      if (d && d.llamaReady) {
        clearInterval(interval);
        const label = d.modelLabel || 'Typhoon 2.1 (Offline Mac GPU)';
        translator.setOfflineBackendStatus(true, label);
        if (!state.isListening) {
          setStatus(`พร้อมใช้งาน 100% Offline (Sherpa-ONNX + ${label})`);
        }
      }
    } catch {}
  }, 1200);
}

// Boot application
wireEvents();
restoreTranscriptBackup();
updateEmptyState();
initAsrWorker();
probeLocalOfflineBundle();

