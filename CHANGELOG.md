# Changelog — Live Interpreter Web & Mac Offline Edition

## [v1.1.0] — 2026-12-26

### Added (All-in-One Air-Gapped Mac Apple Silicon Bundle)
- **ชุดโปรแกรม Offline ก้อนเดียวสำหรับ Mac ที่ออกเน็ตและลง `.dmg` ไม่ได้ (`LiveInterpreter-Mac-Offline.tar`):**
  - มัดรวม `Sherpa-ONNX v2.0.4 WASM (Kroko 2025)` + เอนจิน `llama.cpp` (`llama-server` สำหรับชิป Apple Silicon Metal GPU) + โมเดลแปลภาษาไทย **`SCB 10X Typhoon 2.1 (Gemma 3 4B Q4_K_M GGUF)`** ไว้ในโฟลเดอร์เดียว
  - รันด้วยคำสั่งเดียว `python3 run.py` (ใช้เฉพาะ Python Standard Library ไม่ต้อง `pip install` และปลดล็อก macOS Quarantine `xattr -cr` อัตโนมัติโดยไม่ต้องใช้สิทธิ์ Admin)
  - รองรับทั้ง **แปลภาษาเรียลไทม์ (พร้อมบริบทประโยคก่อนหน้า + แปลงคำอ่านตัวเลข)** และ **สรุปการประชุม (`✨ สรุปประชุม`) แบบ Offline 100%**
- **100% Offline Stylesheet (`styles.css`):** ถอดการพึ่งพา `cdn.tailwindcss.com` ออกทั้งหมด ทำให้หน้าตา UI แสดงผลครบถ้วนแม้ตัดอินเทอร์เน็ต 100%
- **ปรับปรุงระบบ Failover ของ Google Translate บน Browser (`translator.js`):** สั่งพัก Cooldown 60 วินาทีทันทีเมื่อ Google บล็อก CORS/429 (`status === -1`) เพื่อให้สลับไปใช้ Microsoft Translator โดยไม่หน่วง

---

## [v1.0.0] — 2026-12-26

### Initial Serverless Web Release
- **On-Browser Neural Streaming ASR:** `Sherpa-ONNX v2.0.4 (WASM SIMD)` + `Kroko 2025 Zipformer2 English` ทำงานใน `Web Worker` คู่กับ `AudioWorklet` (16kHz downsampler + DC-offset High-Pass + Noise-Gated AGC)
- **Dual Audio Capture:** รองรับทั้งดักเสียงแท็บ/ระบบ (`getDisplayMedia` สำหรับ Meet, Teams, Zoom, YouTube ขณะใส่หูฟัง) และไมโครโฟน (`getUserMedia` + ตัวเลือกสำรอง `Chrome Web Speech`)
- **4-Tier Serverless Translation:** `Google Translate (gtx)` ➔ `Microsoft Translator (Edge)` ➔ `MyMemory` (+ ตัวเลือก `Gemini 2.5 Flash` พร้อม Sliding Window Context)
- **Always-on-top Resizable Multi-Message Popup:** ใช้ `Document Picture-in-Picture API` (พร้อม In-page Resizable Overlay สำรองสำหรับเบราว์เซอร์ที่ไม่รองรับ)
- **Meeting Productivity:** Auto-save ใน `localStorage`, ส่งออกไฟล์ `.txt` พร้อม Timestamp, อ่านออกเสียงภาษาไทย (`speechSynthesis`), และปุ่ม `✨ สรุปประชุม`
- **CI/CD:** GitHub Actions คอมไพล์ Emscripten `4.0.23` อัตโนมัติ พร้อมระบบ Cache และเผยแพร่ขึ้น GitHub Pages
