# Changelog — Live Interpreter Web (Serverless Edition)

## [v1.0.0] — 2026-12-26

### Initial Serverless Web Release
- **On-Browser Neural Streaming ASR:** `Sherpa-ONNX v2.0.4 (WASM SIMD)` + `Kroko 2025 Zipformer2 English` ทำงานใน `Web Worker` คู่กับ `AudioWorklet` (16kHz downsampler + DC-offset High-Pass + Noise-Gated AGC)
- **Dual Audio Capture:** รองรับทั้งดักเสียงแท็บ/ระบบ (`getDisplayMedia` สำหรับ Meet, Teams, Zoom, YouTube ขณะใส่หูฟัง) และไมโครโฟน (`getUserMedia` + ตัวเลือกสำรอง `Chrome Web Speech`)
- **4-Tier Serverless Translation:** `Google Translate (gtx)` ➔ `Microsoft Translator (Edge)` ➔ `MyMemory` (+ ตัวเลือก `Gemini 2.5 Flash` พร้อม Sliding Window Context)
- **Always-on-top Resizable Multi-Message Popup:** ใช้ `Document Picture-in-Picture API` (พร้อม In-page Resizable Overlay สำรองสำหรับเบราว์เซอร์ที่ไม่รองรับ)
- **Meeting Productivity:** Auto-save ใน `localStorage`, ส่งออกไฟล์ `.txt` พร้อม Timestamp, อ่านออกเสียงภาษาไทย (`speechSynthesis`), และปุ่ม `✨ สรุปประชุม` ด้วย Gemini (ทั้งแบบยิง API ในหน้าเว็บ และแบบคัดลอกคำสั่งเปิด `gemini.google.com/app` อัตโนมัติ)
- **CI/CD:** GitHub Actions คอมไพล์ Emscripten `4.0.23` อัตโนมัติ พร้อมระบบ Cache และเผยแพร่ขึ้น GitHub Pages
