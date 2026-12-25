# Live Interpreter Web — Serverless Neural Streaming (EN ➔ TH)

แอปเว็บแปลภาษาเรียลไทม์สำหรับประชุมและดูวิดีโอบน **macOS (Apple Silicon), Ubuntu และ Windows** แบบ **100% Serverless** (ไม่มี Backend Server — รันโมเดล AI ถอดเสียงพูดในเบราว์เซอร์ด้วย WebAssembly SIMD และยิงแปลภาษาตรงจากเบราว์เซอร์)

---

## จุดเด่น
- **Neural Streaming ASR ในเบราว์เซอร์ (`Sherpa-ONNX v2.0.4 WASM SIMD` + `Kroko 2025 Zipformer2`):**
  - ขึ้นข้อความภาษาอังกฤษสดทีละคำ (~0.15 วินาที) พร้อมเครื่องหมาย `,` `.` อัตโนมัติ ไร้เสียงบี๊บ 100%
  - รันแยกใน `Web Worker` + `AudioWorklet` หน้าเว็บลื่น ไม่โดนเบราว์เซอร์หรี่ความเร็วขณะพับหน้าจอ
- **ดักเสียงได้ 2 โหมด:**
  1. **เสียงแท็บ / ระบบ (`getDisplayMedia`):** ดักเสียงจาก Google Meet, Microsoft Teams, Zoom Web, YouTube ขณะใส่หูฟัง AirPods/Headphones ได้ 100%
  2. **ไมโครโฟน (`getUserMedia`):** พร้อมระบบขยายเสียงพูดอัตโนมัติ (DSP Adaptive Gain Control) และตัวเลือกสลับใช้ `Chrome Web Speech (0 MB)`
- **สายแปลภาษาสำรองอัตโนมัติ 4 ชั้น (ไม่ต้องใช้ Server Proxy):**
  - `Google Translate` ➔ `Microsoft Translator` ➔ `MyMemory` (+ ตัวเลือก `Gemini 2.5 Flash`)
- **Popup ซับไตเติลลอยทับโปรแกรมอื่น (`Document Picture-in-Picture`):**
  - เปิดหน้าต่าง Always-on-top ลอยเหนือทุกโปรแกรม ลากขอบย่อ-ขยายขนาดอิสระ แสดงหลายข้อความและเลื่อนย้อนอ่านได้
- **บันทึกไฟล์ `.txt` + Auto-Save + สรุปการประชุมด้วย Gemini (`✨ สรุปประชุม`)**

---

## วิธีใช้งานบน GitHub Pages (แนะนำ — ไม่ต้องลงอะไรในเครื่อง)
1. สร้าง Repository ใหม่แบบ **Public** บน GitHub (เช่น `LiveInterpreter-Web`)
2. Push โฟลเดอร์นี้ขึ้นไปที่ branch `main`
3. GitHub Actions จะคอมไพล์ `Sherpa-ONNX WASM` (ใช้เวลา ~3–4 นาทีในครั้งแรก และ Cache ไว้ให้รอบถัดไปเสร็จใน ~15 วินาที) แล้วเปิดลิงก์เว็บ **`https://<username>.github.io/<repo>/`** ให้อัตโนมัติ
   *(หากเปิดครั้งแรกแล้วยังไม่ขึ้นเว็บ ให้ไปที่ Repo Settings ➔ Pages ➔ Build and deployment ➔ Source เลือก **GitHub Actions**)*
4. เปิดลิงก์บน **Google Chrome** หรือ **Microsoft Edge** (บน Mac กดไอคอน **Install App** บนแถบ URL เพื่อปักหมุดไว้บน Dock ได้เลย)

## วิธีรันแบบ Offline ในเครื่อง (Mac / Ubuntu)
ดาวน์โหลด Artifact `LiveInterpreter-Web-Static` จากแท็บ GitHub Actions แตกไฟล์ลงโฟลเดอร์ แล้วรัน:
```bash
python3 -m http.server 8080
```
จากนั้นเปิด `http://localhost:8080` ใน Chrome หรือ Edge

