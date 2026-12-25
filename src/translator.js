/**
 * 100% Serverless Browser-Direct Multi-Tier Translator (CORS-verified):
 *   1. Google Translate (gtx)
 *   2. Microsoft Translator (Edge direct endpoint - zero API key)
 *   3. MyMemory Translation API
 *   + Optional Primary: Gemini 2.5 Flash (with 1-sentence sliding window context)
 */

const SYSTEM_PROMPT =
  'คุณคือล่ามแปลภาษาสำหรับการประชุมสาย IT/DevOps แปลจากภาษาอังกฤษเป็นภาษาไทยให้กระชับ เป็นธรรมชาติ อ่านง่าย และคงคำศัพท์เทคนิคภาษาอังกฤษไว้ ตอบกลับเฉพาะคำแปลภาษาไทยเท่านั้น';

const RATE_LIMIT_COOLDOWN_MS = 60_000;
const MAX_CACHE_SIZE = 250;

export class TranslationManager {
  constructor(getSettings) {
    this.getSettings = getSettings;
    this.cache = new Map();
    this.cooldowns = {
      google: 0,
      microsoft: 0,
      mymemory: 0,
    };
  }

  putCache(key, value) {
    if (this.cache.size >= MAX_CACHE_SIZE) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(key, value);
  }

  async translate(text, previousContext = null, forceFastFree = false) {
    const clean = (text || '').trim();
    if (!clean) return { translatedText: '', engineUsed: 'None' };

    const settings = this.getSettings();
    const preferred = settings.preferredEngine || 'google';
    const engine = forceFastFree && preferred === 'gemini' ? 'google' : preferred;

    const cacheKey = `${engine}:${clean.toLowerCase()}`;
    if (engine !== 'gemini' && this.cache.has(cacheKey)) {
      return this.cache.get(cacheKey);
    }

    let lastError = '';
    const now = Date.now();

    // Optional Primary: Gemini 2.5 Flash
    if (engine === 'gemini' && settings.geminiApiKey && settings.geminiApiKey.trim()) {
      const { result, error } = await this.translateWithGemini(
        clean,
        previousContext,
        settings.geminiApiKey.trim()
      );
      if (result) {
        return { translatedText: result, engineUsed: 'Gemini 2.5 Flash' };
      }
      if (error) lastError = `Gemini: ${error}`;
    }

    // Optional Primary: Microsoft first if explicitly chosen
    if (engine === 'microsoft' && now >= this.cooldowns.microsoft) {
      const { result, error, status } = await this.translateWithMicrosoft(clean);
      if (result) {
        const out = { translatedText: result, engineUsed: 'Microsoft Translator' };
        this.putCache(cacheKey, out);
        return out;
      }
      if (status === 429) this.cooldowns.microsoft = now + RATE_LIMIT_COOLDOWN_MS;
      if (error) lastError = `Microsoft: ${error}`;
    }

    // Tier 1: Google Translate (gtx)
    if (now >= this.cooldowns.google) {
      const { result, error, status } = await this.translateWithGoogleGtx(clean);
      if (result) {
        const out = { translatedText: result, engineUsed: 'Google Translate' };
        this.putCache(cacheKey, out);
        return out;
      }
      if (status === 429) this.cooldowns.google = now + RATE_LIMIT_COOLDOWN_MS;
      if (error) lastError = `Google: ${error}`;
    }

    // Tier 2 (Right after Google): Microsoft Translator (zero-key Edge endpoint)
    if (engine !== 'microsoft' && now >= this.cooldowns.microsoft) {
      const { result, error, status } = await this.translateWithMicrosoft(clean);
      if (result) {
        const out = { translatedText: result, engineUsed: 'Microsoft Translator' };
        this.putCache(cacheKey, out);
        return out;
      }
      if (status === 429) this.cooldowns.microsoft = now + RATE_LIMIT_COOLDOWN_MS;
      if (error) lastError = `Microsoft: ${error}`;
    }

    // Tier 3: MyMemory API
    if (now >= this.cooldowns.mymemory) {
      const { result, error, status } = await this.translateWithMyMemory(clean);
      if (result) {
        const out = { translatedText: result, engineUsed: 'MyMemory' };
        this.putCache(cacheKey, out);
        return out;
      }
      if (status === 429) this.cooldowns.mymemory = now + RATE_LIMIT_COOLDOWN_MS;
      if (error) lastError = `MyMemory: ${error}`;
    }

    const detail = lastError ? ` (${lastError})` : '';
    return {
      translatedText: `ไม่สามารถแปลข้อความได้ในขณะนี้${detail}`,
      engineUsed: 'Error',
    };
  }

  async summarizeMeetingWithGemini(transcriptText, apiKey) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const prompt =
      'ช่วยสรุปบันทึกการประชุม/วิดีโอต่อไปนี้เป็นภาษาไทยให้อ่านง่าย แบ่งเป็น:\n' +
      '1. สรุปภาพรวม (Executive Summary)\n' +
      '2. ประเด็นสำคัญ (Key Takeaways)\n' +
      '3. สิ่งที่ต้องทำต่อ (Action Items)\n' +
      'คงคำศัพท์เทคนิคภาษาอังกฤษที่สำคัญไว้:\n\n' +
      transcriptText;

    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.25, maxOutputTokens: 1536 },
      }),
    });

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const data = await resp.json();
    const out = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!out) throw new Error('ไม่ได้รับข้อความสรุปจาก Gemini');
    return out;
  }

  async translateWithGoogleGtx(text) {
    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=th&dt=t&q=${encodeURIComponent(text)}`;
      const resp = await fetch(url, { method: 'GET' });
      if (!resp.ok) return { result: null, error: `HTTP ${resp.status}`, status: resp.status };
      const data = await resp.json();
      const sentences = Array.isArray(data?.[0]) ? data[0] : [];
      const joined = sentences
        .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
        .join('')
        .trim();
      return { result: joined || null, error: null, status: resp.status };
    } catch (e) {
      return { result: null, error: e.name || 'NetworkError', status: -1 };
    }
  }

  async translateWithMicrosoft(text) {
    try {
      const url = 'https://edge.microsoft.com/translate/translatetext?from=en&to=th&isEnterpriseClient=false';
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([text]),
      });
      if (!resp.ok) return { result: null, error: `HTTP ${resp.status}`, status: resp.status };
      const data = await resp.json();
      const translations = data?.[0]?.translations;
      if (!Array.isArray(translations) || !translations.length) {
        return { result: null, error: 'Empty', status: resp.status };
      }
      const joined = translations
        .map((t) => t?.text || '')
        .filter(Boolean)
        .join(' ')
        .trim();
      return { result: joined || null, error: null, status: resp.status };
    } catch (e) {
      return { result: null, error: e.name || 'NetworkError', status: -1 };
    }
  }

  async translateWithMyMemory(text) {
    try {
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en|th`;
      const resp = await fetch(url, { method: 'GET' });
      if (!resp.ok) return { result: null, error: `HTTP ${resp.status}`, status: resp.status };
      const data = await resp.json();
      if (data?.responseStatus === 429) {
        return { result: null, error: 'HTTP 429', status: 429 };
      }
      const out = (data?.responseData?.translatedText || '').trim();
      return { result: out || null, error: null, status: resp.status };
    } catch (e) {
      return { result: null, error: e.name || 'NetworkError', status: -1 };
    }
  }

  async translateWithGemini(text, previousContext, apiKey) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
      const userPrompt = previousContext
        ? `บริบทประโยคก่อนหน้า (ห้ามแปลซ้ำ ใช้เพื่ออ้างอิงสรรพนามเท่านั้น):\n${previousContext}\n\nแปลประโยคปัจจุบันเป็นภาษาไทย:\n${text}`
        : text;

      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ parts: [{ text: userPrompt }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 256 },
        }),
      });
      if (!resp.ok) return { result: null, error: `HTTP ${resp.status}` };
      const data = await resp.json();
      const out = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      return { result: out || null, error: null };
    } catch (e) {
      return { result: null, error: e.name || 'NetworkError' };
    }
  }
}
