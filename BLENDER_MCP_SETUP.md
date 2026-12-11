# ติดตั้ง Blender MCP ให้ Claude สั่งงาน Blender ได้

> คู่มือภาษาไทย สำหรับเครื่อง Windows ของโปรเจกต์นี้ (Blender 5.3.1 ติดตั้งผ่าน Steam)

## ภาพรวม

Blender MCP มี 2 ส่วนที่ต้องทำงานคู่กัน

1. **Add-on ใน Blender** เปิด socket server ที่ `127.0.0.1:9876` รอรับคำสั่ง Python
2. **MCP server ฝั่ง Claude** แปลงคำสั่งของ Claude เป็นข้อความส่งเข้า socket นั้น

## ขั้นตอนที่ 1: ติดตั้ง add-on ใน Blender

1. เปิด Blender → `Edit > Preferences > Get Extensions` (หรือ `Add-ons`)
2. ค้นหา **MCP** แล้วติดตั้ง add-on ทางการ (หรือดาวน์โหลด `addon.py` จาก https://github.com/ahujasid/blender-mcp แล้วใช้ `Install from Disk...`)
3. เปิดใช้งาน (ติ๊กถูก)
4. ในหน้าต่าง 3D กด `N` เปิดแถบข้าง → แท็บ **BlenderMCP** → กด **Connect / Start Server**
   จะขึ้นว่าทำงานอยู่ที่ port 9876

ทุกครั้งที่เปิด Blender ใหม่ ต้องกด Start Server อีกครั้ง (ยกเว้นตั้งให้เริ่มอัตโนมัติใน add-on)

## ขั้นตอนที่ 2: ฝั่ง Claude

### ก. Claude Desktop (แท็บ Chat)
ติดตั้ง extension Blender จาก `Settings > Extensions` ได้เลย หรือเพิ่มใน `claude_desktop_config.json`
```json
{
  "mcpServers": {
    "blender": { "command": "uvx", "args": ["blender-mcp"] }
  }
}
```
ต้องมี `uv` ก่อน: เปิด PowerShell แล้วรัน
`powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`

### ข. Claude Code (แท็บ Code) ที่ใช้ทำโปรเจกต์นี้
เพิ่ม MCP server ด้วยคำสั่ง (ในโฟลเดอร์โปรเจกต์)
```
claude mcp add blender -- uvx blender-mcp
```
**หรือไม่ต้องติดตั้งอะไรเลย**: โปรเจกต์นี้มี `tools/blender_exec.ps1` ที่คุยกับ socket ของ add-on ตรง ๆ
```
powershell -ExecutionPolicy Bypass -File tools\blender_exec.ps1 -File blender\make_train.py
```
ตอนนี้ใช้วิธีนี้อยู่ ได้ผลแล้ว (สร้างรถไฟ `models/train_lead.glb`, `train_car.glb`)

## ทดสอบว่าเชื่อมได้
```
powershell -Command "Test-NetConnection 127.0.0.1 -Port 9876"
```
`TcpTestSucceeded : True` แปลว่า Blender เปิด server แล้ว

## โปรโตคอล (สำหรับคนเขียนสคริปต์ต่อ)
- ส่ง JSON: `{"type":"execute","code":"<python>","strict_json":false}` ตามด้วยไบต์ `\0`
- คำตอบเป็น JSON ปิดท้ายด้วย `\0`: `{"status":"ok","result":{...},"stdout":"..."}`
- โค้ด Python ต้องตั้งค่าตัวแปร dict ชื่อ `result` เพื่อส่งค่ากลับ
- โค้ดรันในเธรดหลักของ Blender ใช้ `bpy` ได้ทุกอย่าง

## ปัญหาที่เจอบ่อย
| อาการ | แก้ |
|---|---|
| Connection refused | ยังไม่ได้กด Start Server ในแท็บ BlenderMCP |
| Client timed out | ส่งข้อความโดยไม่มี `\0` ปิดท้าย หรือใช้ `type` ผิด |
| `exec() arg 1 must be a string` | ไฟล์ถูกอ่านเป็น array ของบรรทัด ต้องอ่านเป็น string เดียว (สคริปต์แก้แล้ว) |
| ภาษาไทยในพาธเพี้ยน | อ่านไฟล์ด้วย UTF-8 และใช้ raw string `r"..."` ใน Python |
