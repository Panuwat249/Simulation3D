# =========================================================
# import_redline.py : turn a converted SketchUp train (GLB) into the two car
# models the web app uses, keeping the model's own colours (real livery).
#
# 1. Convert red+line.skp -> models/source/red_line.glb (see docs/HANDOFF.md, section "Red Line model")
# 2. Run:  powershell -File tools\blender_exec.ps1 -File blender\import_redline.py
# 3. Run:  powershell -File tools\embed_models.ps1
#
# What it does:
#   * imports the GLB, joins everything into one object
#   * finds the long horizontal axis and turns the model so its front faces web +Z
#     (set FLIP = True below if the train ends up running backwards)
#   * if the file contains a whole multi-car train, cuts it into CARS equal cars
#   * scales so the body width = 0.8 units (same gauge as the app), wheels on y = 0
#   * exports models/train_lead.glb (first car) and models/train_car.glb (a middle car)
#   * writes models/meta.json with the car length so the simulator spaces cars correctly
# =========================================================
import bpy, bmesh, os, json, math
from mathutils import Vector, Matrix

ROOT = r"C:\Users\Mawin\OneDrive\SRTET\เว็ปเพจ\โปรแกรมต่างๆ\Simmulation Train"
SRC = os.path.join(ROOT, "models", "source", "red_line.glb")
OUT = os.path.join(ROOT, "models")
CARS = 0          # 0 = guess from proportions (a single car is about 6.5x longer than wide)
FLIP = False      # True if the cab ends up at the back
WIDTH = 0.8

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
bpy.ops.import_scene.gltf(filepath=SRC)
meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
bpy.ops.object.select_all(action='DESELECT')
for o in meshes: o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
bpy.ops.object.join()
train = bpy.context.view_layer.objects.active
train.name = "RedLine"

def bounds(o):
    pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return mn, mx

# long axis -> Blender -Y (glTF +Z = front in the web app)
mn, mx = bounds(train)
size = mx - mn
rot = Matrix.Identity(4)
if size.x > size.y:
    rot = Matrix.Rotation(math.pi / 2, 4, 'Z')
if FLIP:
    rot = Matrix.Rotation(math.pi, 4, 'Z') @ rot
train.data.transform(rot)
train.data.update()
mn, mx = bounds(train)
size = mx - mn
centre = (mn + mx) / 2
train.data.transform(Matrix.Translation(Vector((-centre.x, -centre.y, -mn.z))))
s = WIDTH / size.x
train.data.transform(Matrix.Scale(s, 4))
train.data.update()
mn, mx = bounds(train)
length = mx.y - mn.y
ratio = length / WIDTH
cars = CARS or max(1, round(ratio / 6.5))
car_len = length / cars

def cut_car(index, name):
    """Copy the train and keep only the slice of car `index` (0 = front at -Y)."""
    dup = train.copy(); dup.data = train.data.copy(); dup.name = name
    bpy.context.collection.objects.link(dup)
    y0 = mn.y + car_len * index
    y1 = y0 + car_len
    bm = bmesh.new(); bm.from_mesh(dup.data)
    for plane_co, plane_no in (((0, y0, 0), (0, -1, 0)), ((0, y1, 0), (0, 1, 0))):
        if (plane_no[1] < 0 and y0 <= mn.y + 1e-6) or (plane_no[1] > 0 and y1 >= mx.y - 1e-6):
            continue
        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=plane_co, plane_no=plane_no, clear_outer=True)
    bm.to_mesh(dup.data); bm.free()
    dup.data.transform(Matrix.Translation(Vector((0, -(y0 + y1) / 2, 0))))
    return dup

lead = cut_car(0, "TrainLead")
mid = cut_car(min(1, cars - 1), "TrainCar")
train.hide_set(True)

def export(o, path):
    bpy.ops.object.select_all(action='DESELECT')
    o.hide_set(False); o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=True, export_yup=True)

export(lead, os.path.join(OUT, "train_lead.glb"))
export(mid, os.path.join(OUT, "train_car.glb"))
with open(os.path.join(OUT, "meta.json"), "w") as f:
    json.dump({"carLen": round(car_len, 4), "width": WIDTH, "source": "red_line.glb", "cars_in_source": cars}, f)
result = {"ok": True, "cars_detected": cars, "car_length_units": round(car_len, 3), "train_length_units": round(length, 3)}
