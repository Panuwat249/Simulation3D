# =========================================================
# import_redline_blend.py : the user's real SRT Red Line train (models/red+line.blend,
# converted from red+line.skp) -> web car models, keeping the real livery and textures.
#
# Run (background Blender, does not touch the open Blender window):
#   powershell -ExecutionPolicy Bypass -File tools\blender_bg.ps1 -Blend models\red+line.blend -Script blender\import_redline_blend.py
# then: powershell -ExecutionPolicy Bypass -File tools\embed_models.ps1
#
# The source holds a whole 6-car train standing on a track, along +Y, in metres:
#   cars start at y = 10.30 and repeat every 19.78 m, car 5 (y 109..129) is the front cab,
#   body spans x -0.69..2.33 (centre 0.825), rail top at z ~ 0.45.
# It also holds track, people figures and other scenery: only objects inside one car's box are used.
# Runs in a background Blender that opened red+line.blend itself; the file is never saved.
# =========================================================
import bpy, os, json, math, re
from mathutils import Vector, Matrix

ROOT = r"C:\Users\Mawin\OneDrive\SRTET\เว็ปเพจ\โปรแกรมต่างๆ\Simmulation Train"
SRC = os.path.join(ROOT, "models", "red+line.blend")
OUT = os.path.join(ROOT, "models")

CAR0, PITCH = 10.30, 19.78      # first car start, car pitch (m)
X_CENTRE = 0.825
WIDTH_M = 3.02                  # body width incl. mirrors (m)
WIDTH = 0.80                    # body width in the web app (units)
S = WIDTH / WIDTH_M             # metres -> app units
LEAD_CAR, MID_CAR = 5, 3        # car indices (5 = front cab, 3 = plain trailer)
FACE_CAP = 300                  # per-object face budget before decimation kicks in
MIN_RATIO = 0.05
MAX_TEX = 1024
PEOPLE_RE = re.compile(r"stacy|chris|derrick|person|people|human|figure|passenger|woman|\bman\b|kid|child", re.I)

def ensure_scene():
    if os.path.normcase(bpy.data.filepath) != os.path.normcase(SRC):
        bpy.ops.wm.open_mainfile(filepath=SRC)
    return bpy.context.scene

def ancestors(o):
    while o is not None:
        yield o
        o = o.parent

def world_box(o):
    pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return mn, mx

def build_car(sc, k, name):
    y0 = CAR0 + k * PITCH
    y1 = y0 + PITCH
    dg = sc.view_layers[0].depsgraph
    picked, people, faces_in, track_top = [], 0, 0, 0.0
    for o in sc.collection.all_objects:
        if o.type != 'MESH' or not o.data.polygons:
            continue
        mn, mx = world_box(o)
        c = (mn + mx) / 2
        if not (-2 < c.x < 4 and -1 < c.z < 6 and y0 < c.y < y1):
            continue
        if mx.y - mn.y > 25:                       # rails running under the whole train
            continue
        if mx.z < 0.47:                            # sleepers / track bed
            track_top = max(track_top, mx.z)
            continue
        if any(PEOPLE_RE.search(a.name) or (a.data and PEOPLE_RE.search(getattr(a.data, "name", ""))) for a in ancestors(o)):
            people += 1
            continue
        picked.append(o)
    parts = []
    coll = bpy.data.collections.new(name + "_parts")
    sc.collection.children.link(coll)
    for o in picked:
        n = len(o.data.polygons)
        faces_in += n
        mod = None
        if n > FACE_CAP:
            mod = o.modifiers.new("web_decimate", 'DECIMATE')
            mod.ratio = max(MIN_RATIO, FACE_CAP / n)
            mod.use_collapse_triangulate = True
    dg.update()
    for o in picked:
        me = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
        me.transform(o.matrix_world)
        ob = bpy.data.objects.new(o.name + "_web", me)
        coll.objects.link(ob)
        parts.append(ob)
        m = o.modifiers.get("web_decimate")
        if m:
            o.modifiers.remove(m)
    # join every part into one object (needs an operator context in this scene)
    try:
        vl = sc.view_layers[0]
        for ob in sc.objects:
            ob.select_set(False)
        for ob in parts:
            ob.select_set(True)
        vl.objects.active = parts[0]
        with bpy.context.temp_override(scene=sc, view_layer=vl, active_object=parts[0],
                                       selected_objects=parts, selected_editable_objects=parts):
            bpy.ops.object.join()
        car = vl.objects.active
        car.name = name
        me = car.data
        # rail top: wheels sit on the rail; fall back to the track bed top
        mn, mx = world_box(car)
        z_rail = track_top if track_top > 0.2 else mn.z
        yc = (y0 + y1) / 2
        # centre, put the front towards Blender -Y (= web +Z), scale to app units
        me.transform(Matrix.Translation(Vector((-X_CENTRE, -yc, -z_rail))))
        me.transform(Matrix.Rotation(math.pi, 4, 'Z'))
        me.transform(Matrix.Scale(S, 4))
        me.update()
        # weld duplicated SketchUp vertices
        import bmesh
        bm = bmesh.new(); bm.from_mesh(me)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0004)
        # cut away anything reaching into the neighbouring cars (couplers, long roof parts)
        half = PITCH * S / 2
        for co, no in (((0, -half, 0), (0, -1, 0)), ((0, half, 0), (0, 1, 0))):
            geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
            bmesh.ops.bisect_plane(bm, geom=geom, plane_co=co, plane_no=no, clear_outer=True)
        bm.to_mesh(me); bm.free()
        me.update()
        car.matrix_world = Matrix.Identity(4)
        vs = [v.co for v in me.vertices]
        mn = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
        mx = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
        info = {"faces_in": faces_in, "faces_out": len(me.polygons), "objects": len(picked), "people_skipped": people,
                "length": round(mx.y - mn.y, 3), "width": round(mx.x - mn.x, 3), "height": round(mx.z - mn.z, 3),
                "z_min": round(mn.z, 3), "materials": len(me.materials)}
        # export
        for ob in sc.objects:
            ob.select_set(False)
        car.select_set(True)
        vl.objects.active = car
        with bpy.context.temp_override(scene=sc, view_layer=vl, active_object=car,
                                       selected_objects=[car], selected_editable_objects=[car]):
            bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, name + ".glb"), export_format='GLB',
                                      use_selection=True, export_apply=True, export_yup=True,
                                      export_image_format='JPEG', export_jpeg_quality=85)
    finally:
        pass
    return car, info

sc = ensure_scene()
sc.view_layers[0].update()
# shrink big textures so the web file stays small
for img in bpy.data.images:
    if img.size[0] > MAX_TEX or img.size[1] > MAX_TEX:
        f = MAX_TEX / max(img.size)
        img.scale(max(1, int(img.size[0] * f)), max(1, int(img.size[1] * f)))
for old in ("train_lead", "train_car"):
    o = bpy.data.objects.get(old)
    if o and o.users_scene and o.users_scene[0] == sc:
        bpy.data.objects.remove(o, do_unlink=True)
lead, li = build_car(sc, LEAD_CAR, "train_lead")
mid, mi = build_car(sc, MID_CAR, "train_car")
car_len = max(li["length"], mi["length"])
with open(os.path.join(OUT, "meta.json"), "w") as f:
    json.dump({"carLen": round(PITCH * S - 0.25, 4), "width": WIDTH, "source": "red+line.blend", "real": True}, f)
result = {"lead": li, "car": mi,
          
          "glb_kb": {n: round(os.path.getsize(os.path.join(OUT, n + ".glb")) / 1024) for n in ("train_lead", "train_car")}}

print('RESULT_JSON ' + json.dumps(result))
