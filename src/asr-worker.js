/**
 * Dedicated Web Worker running Sherpa-ONNX v2.0.4 (WASM SIMD)
 * + Kroko 2025 Streaming Zipformer2 English (punctuated, mixed-case, real-time word-by-word).
 *
 * Runs completely off the main UI thread so the browser & Picture-in-Picture popup remain 60 FPS.
 */

const SAMPLE_RATE = 16000;
const MIN_WORDS_IMMEDIATE_FLUSH = 4;
const AUTO_SPLIT_WORDS = 14;
const SHORT_PHRASE_DEBOUNCE_MS = 1250;
const CONJUNCTIONS = new Set([
  'and', 'but', 'because', 'so', 'which', 'that', 'while', 'when', 'if', 'then'
]);

let recognizer = null;
let stream = null;
let isReady = false;

let committedStreamWords = [];
let pendingShortWords = [];
let shortPhraseTimer = null;
let lastEmittedPartial = '';

function splitWords(text) {
  return text.trim().split(/\s+/).filter(Boolean);
}

function normalizeWord(w) {
  return w.toLowerCase().replace(/^[,.\?!;:"']+|[,.\?!;:"']+$/g, '');
}

function findUncommittedIndexInSameStream(rawWords, committed) {
  if (!committed.length || !rawWords.length) return 0;

  const anchorSize = Math.min(2, committed.length);
  const anchor = committed.slice(-anchorSize).map(normalizeWord);
  const expected = committed.length;
  const from = Math.max(anchorSize, expected - 3);
  const to = Math.min(rawWords.length, expected + 3);

  if (from <= to) {
    for (let endPos = from; endPos <= to; endPos++) {
      const sub = rawWords.slice(endPos - anchorSize, endPos).map(normalizeWord);
      if (sub.every((v, idx) => v === anchor[idx])) {
        return endPos;
      }
    }
  }

  const lastWord = normalizeWord(committed[committed.length - 1]);
  const sFrom = Math.max(1, expected - 2);
  const sTo = Math.min(rawWords.length, expected + 2);
  if (sFrom <= sTo && lastWord.length > 0) {
    for (let endPos = sFrom; endPos <= sTo; endPos++) {
      if (normalizeWord(rawWords[endPos - 1]) === lastWord) {
        return endPos;
      }
    }
  }

  return Math.min(expected, rawWords.length);
}

function hasCompletedSentenceBoundary(words) {
  if (words.length < MIN_WORDS_IMMEDIATE_FLUSH + 2) return false;
  for (let i = MIN_WORDS_IMMEDIATE_FLUSH - 1; i < words.length - 2; i++) {
    const w = words[i];
    if (w.endsWith('.') || w.endsWith('?') || w.endsWith('!')) {
      return true;
    }
  }
  return false;
}

function findBestCutIndex(words, isFinalEndpoint) {
  const guard = isFinalEndpoint ? 0 : 2;
  const punctMax = Math.min(words.length - guard, 15);

  if (punctMax >= MIN_WORDS_IMMEDIATE_FLUSH) {
    for (let i = MIN_WORDS_IMMEDIATE_FLUSH - 1; i < punctMax; i++) {
      const w = words[i];
      if (w.endsWith('.') || w.endsWith('?') || w.endsWith('!')) {
        return i + 1;
      }
    }
  }

  const minCut = isFinalEndpoint ? 5 : 6;
  const maxCut = Math.min(words.length - guard, 15);
  if (maxCut < minCut) return null;

  for (let i = minCut - 1; i < maxCut; i++) {
    const w = words[i];
    if (w.endsWith(',') || w.endsWith(';')) {
      return i + 1;
    }
  }

  for (let i = minCut; i < maxCut; i++) {
    if (CONJUNCTIONS.has(normalizeWord(words[i]))) {
      return i;
    }
  }

  return Math.min(12, maxCut);
}

function emitPartial(text) {
  if (text !== lastEmittedPartial) {
    lastEmittedPartial = text;
    self.postMessage({ type: 'partial', text });
  }
}

function emitFinal(text) {
  const clean = text.trim();
  if (clean.length > 0) {
    self.postMessage({ type: 'final', text: clean });
  }
}

function flushPendingNow() {
  if (shortPhraseTimer) {
    clearTimeout(shortPhraseTimer);
    shortPhraseTimer = null;
  }

  let streamRemainder = [];
  if (recognizer && stream) {
    const rawText = (recognizer.getResult(stream).text || '').trim();
    if (rawText.length > 0) {
      const rawWords = splitWords(rawText);
      const startIdx = findUncommittedIndexInSameStream(rawWords, committedStreamWords);
      streamRemainder = rawWords.slice(startIdx);
    }
    recognizer.reset(stream);
  }

  committedStreamWords = [];
  const all = pendingShortWords.concat(streamRemainder);
  pendingShortWords = [];
  emitPartial('');
  if (all.length > 0) {
    emitFinal(all.join(' '));
  }
}

function resetSession() {
  if (shortPhraseTimer) {
    clearTimeout(shortPhraseTimer);
    shortPhraseTimer = null;
  }
  pendingShortWords = [];
  committedStreamWords = [];
  if (recognizer && stream) {
    recognizer.reset(stream);
  }
  emitPartial('');
}

function processSamples(samples) {
  if (!isReady || !recognizer || !samples || samples.length === 0) return;

  if (!stream) {
    stream = recognizer.createStream();
  }

  // IMPORTANT: JS Sherpa-ONNX OnlineStream signature is acceptWaveform(sampleRate, samples)
  stream.acceptWaveform(SAMPLE_RATE, samples);
  while (recognizer.isReady(stream)) {
    recognizer.decode(stream);
  }

  const rawText = (recognizer.getResult(stream).text || '').trim();
  const isEndpoint = recognizer.isEndpoint(stream);
  const flushedSentences = [];

  if (rawText.length > 0) {
    const rawWords = splitWords(rawText);
    const startIdx = findUncommittedIndexInSameStream(rawWords, committedStreamWords);
    const uncommitted = rawWords.slice(startIdx);

    const combined = pendingShortWords.concat(uncommitted);
    let pendingCount = pendingShortWords.length;

    while (combined.length >= AUTO_SPLIT_WORDS || hasCompletedSentenceBoundary(combined)) {
      const cut = findBestCutIndex(combined, false);
      if (!cut) break;

      const chunk = combined.slice(0, cut).join(' ').trim();
      if (chunk) flushedSentences.push(chunk);

      const fromPending = Math.min(cut, pendingCount);
      const fromStream = cut - fromPending;
      if (fromPending > 0) {
        pendingShortWords.splice(0, fromPending);
        pendingCount -= fromPending;
      }
      if (fromStream > 0) {
        committedStreamWords.push(...combined.slice(fromPending, cut));
      }
      combined.splice(0, cut);
    }

    if (isEndpoint) {
      if (shortPhraseTimer) {
        clearTimeout(shortPhraseTimer);
        shortPhraseTimer = null;
      }
      committedStreamWords = [];
      recognizer.reset(stream);

      pendingShortWords = combined.slice();
      while (pendingShortWords.length >= AUTO_SPLIT_WORDS) {
        const cut = findBestCutIndex(pendingShortWords, true);
        if (!cut) break;
        const chunk = pendingShortWords.slice(0, cut).join(' ').trim();
        if (chunk) flushedSentences.push(chunk);
        pendingShortWords.splice(0, cut);
      }

      if (pendingShortWords.length > 0) {
        const tail = pendingShortWords.join(' ').trim();
        const endsPunct = tail.endsWith('.') || tail.endsWith('?') || tail.endsWith('!');
        if (endsPunct || pendingShortWords.length >= MIN_WORDS_IMMEDIATE_FLUSH) {
          flushedSentences.push(tail);
          pendingShortWords = [];
          emitPartial('');
        } else {
          emitPartial(tail);
          shortPhraseTimer = setTimeout(() => {
            flushPendingNow();
          }, SHORT_PHRASE_DEBOUNCE_MS);
        }
      } else {
        emitPartial('');
      }
    } else {
      emitPartial(combined.join(' ').trim());
    }
  } else if (isEndpoint) {
    committedStreamWords = [];
    recognizer.reset(stream);
  }

  for (const s of flushedSentences) {
    emitFinal(s);
  }
}

self.Module = {
  locateFile(path, scriptDirectory = '') {
    return scriptDirectory + path;
  },
  setStatus(status) {
    if (!status) return;
    const dl = status.match(/Downloading data\.\.\. \((\d+)\/(\d+)\)/);
    if (dl) {
      const loaded = Number(dl[1]);
      const total = Number(dl[2]);
      const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
      const mbLoaded = (loaded / 1048576).toFixed(1);
      const mbTotal = (total / 1048576).toFixed(1);
      self.postMessage({
        type: 'loading',
        percent: pct,
        message: `กำลังดาวน์โหลดโมเดล Neural ASR เข้า Cache เบราว์เซอร์... ${pct}% (${mbLoaded}/${mbTotal} MB)`
      });
      return;
    }
    if (status === 'Running...') {
      self.postMessage({
        type: 'loading',
        percent: 99,
        message: 'กำลังเตรียมสมอง AI Sherpa-ONNX (Kroko Zipformer2)...'
      });
    }
  },
  onRuntimeInitialized() {
    try {
      const krokoConfig = {
        featConfig: {
          sampleRate: SAMPLE_RATE,
          featureDim: 80
        },
        modelConfig: {
          transducer: {
            encoder: './encoder.onnx',
            decoder: './decoder.onnx',
            joiner: './joiner.onnx'
          },
          paraformer: { encoder: '', decoder: '' },
          zipformer2Ctc: { model: '' },
          nemoCtc: { model: '' },
          toneCtc: { model: '' },
          tokens: './tokens.txt',
          numThreads: 1,
          provider: 'cpu',
          debug: 0,
          modelType: 'zipformer2',
          modelingUnit: '',
          bpeVocab: ''
        },
        decodingMethod: 'modified_beam_search',
        maxActivePaths: 4,
        enableEndpoint: 1,
        rule1MinTrailingSilence: 2.4,
        rule2MinTrailingSilence: 1.15,
        rule3MinUtteranceLength: 16,
        hotwordsFile: '',
        hotwordsScore: 1.5,
        ctcFstDecoderConfig: { graph: '', maxActive: 3000 },
        ruleFsts: '',
        ruleFars: ''
      };

      recognizer = createOnlineRecognizer(self.Module, krokoConfig);
      stream = recognizer.createStream();
      isReady = true;
      self.postMessage({
        type: 'ready',
        message: 'พร้อมใช้งาน (Sherpa-ONNX Kroko Neural Streaming • ไร้เสียงบี๊บ)'
      });
    } catch (err) {
      self.postMessage({
        type: 'error',
        message: 'โหลดโมเดล WASM ไม่สำเร็จ: ' + (err && err.message ? err.message : String(err))
      });
    }
  }
};

self.onmessage = (e) => {
  const msg = e.data || {};
  switch (msg.type) {
    case 'init':
      try {
        importScripts('./sherpa-onnx-asr.js', './sherpa-onnx-wasm-main-asr.js');
      } catch (err) {
        self.postMessage({
          type: 'wasm_missing',
          message: 'ไม่พบไฟล์ WASM ในโฟลเดอร์ (ต้องเปิดผ่าน GitHub Pages ที่บิลด์แล้ว หรือสลับใช้ Chrome Web Speech ชั่วคราว)'
        });
      }
      break;
    case 'audio':
      processSamples(msg.samples);
      break;
    case 'flush':
      flushPendingNow();
      break;
    case 'reset':
      resetSession();
      break;
  }
};

