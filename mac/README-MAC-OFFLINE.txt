===================================================================
Live Interpreter — ชุดโปรแกรม Offline 100% สำหรับ Mac (Apple Silicon)
ประกอบด้วย:
  1. Sherpa-ONNX v2.0.4 + Kroko 2025 (ถอดเสียงภาษาอังกฤษสดไร้เสียงบี๊บ)
  2. llama.cpp Apple Metal GPU + SCB 10X Typhoon 2.1 (แปลไทย + สรุปประชุม)
  3. หน้าเว็บ UI + Popup ซับไตเติลลอยทับทุกโปรแกรม (Offline CSS 100%)
===================================================================

วิธีเปิดใช้งานบนเครื่อง Mac (ไม่ต้องติดตั้ง .dmg และไม่ต้องต่ออินเทอร์เน็ต):

1. แตกไฟล์ LiveInterpreter-Mac-Offline.tar (ดับเบิลคลิกใน Finder หรือรัน):
     tar -xf LiveInterpreter-Mac-Offline.tar

2. เปิด Terminal เข้าไปในโฟลเดอร์ แล้วรันคำสั่งเดียว:
     cd LiveInterpreter-Mac-Offline
     python3 run.py

   (หรือดับเบิลคลิกไฟล์ Start-LiveInterpreter.command)

3. เบราว์เซอร์ Chrome / Edge จะเด้งเปิดหน้า http://localhost:8080 อัตโนมัติ
   รอประมาณ 2-4 วินาทีให้โมเดล Typhoon 2.1 โหลดเข้าชิป Metal GPU
   เมื่อขึ้น "พร้อมใช้งาน 100% Offline" ก็กด ▶ เริ่มแปลได้เลย!

หมายเหตุ: หากต้องการอัปเกรดเป็นรุ่นใหญ่ Typhoon 2.1 (12B) ในอนาคต
เพียงนำไฟล์ typhoon2.1-gemma3-12b-q4_k_m.gguf มาวางในโฟลเดอร์ models/
ตัวรัน run.py จะเลือกใช้รุ่น 12B ให้อัตโนมัติทันที

