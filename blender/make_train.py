# =========================================================
# make_train.py : builds two low-poly EMU cars in Blender and exports GLB
#   models/train_lead.glb  (cab car)     models/train_car.glb (middle car)
# Run through the Blender MCP socket:  tools\blender_exec.ps1 -File blender\make_train.py
# or paste into Blender > Scripting and press Run.
#
# Conventions the web app relies on (js/render.js > buildCar):
#   * units = scene units of the web app. Car length 1.9 along +Z (front = +Z), width ~0.8
#   * origin at the car centre, y = 0 is the rail top (wheels touch y = 0)
#   * material names: "Body" (recoloured per train), "Glass", "Lamp", "TailLamp", "Dark", "Roof", "Stripe", "Metal"
# Blender is Z-up; glTF export converts to Y-up, so we build with Blender axes:
#   Blender X = width, Blender Y = -(length) ... we build length along Blender -Y so glTF +Z is the front.
# =========================================================
import bpy, bmesh, math, os

OUT_DIR = os.path.join(os.path.dirname(bpy.data.filepath) if bpy.data.filepath else "", "")
# Absolute output folder (set by the caller through the TRACKLAB_OUT variable inside this file)
OUT = r"C:\Users\Mawin\OneDrive\SRTET\เว็ปเพจ\โปรแกรมต่างๆ\Simmulation Train\models"

L = 1.9      # car length
W = 0.80     # body width
H0 = 0.16    # body bottom above rail top
H1 = 0.95    # roof top

def clear_scene():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials):
        for d in list(coll):
            if d.users == 0:
                coll.remove(d)

def material(name, color, rough=0.5, metal=0.0, emit=None, alpha=1.0):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if emit:
        bsdf.inputs["Emission Color"].default_value = (*emit, 1)
        bsdf.inputs["Emission Strength"].default_value = 1.0
    if alpha < 1:
        bsdf.inputs["Alpha"].default_value = alpha
        m.blend_method = 'BLEND'
    return m

def srgb(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(((x + 0.055) / 1.055) ** 2.4 if x > 0.04045 else x / 12.92 for x in c)

M = {}
def mats():
    M['Body'] = material("Body", srgb("#c8202b"), 0.35, 0.1)
    M['Glass'] = material("Glass", srgb("#1e2a33"), 0.08, 0.4)
    M['Lamp'] = material("Lamp", srgb("#fffbe8"), 0.2, 0.0, emit=srgb("#fff2c0"))
    M['TailLamp'] = material("TailLamp", srgb("#ff5a4a"), 0.3, 0.0, emit=srgb("#ff3a2a"))
    M['Dark'] = material("Dark", srgb("#2a2f33"), 0.7, 0.2)
    M['Roof'] = material("Roof", srgb("#dfe3e2"), 0.55, 0.2)
    M['Stripe'] = material("Stripe", srgb("#f5f3ee"), 0.4, 0.0)
    M['Metal'] = material("Metal", srgb("#9aa2a7"), 0.3, 0.8)
    M['Door'] = material("Door", srgb("#e9ebe8"), 0.45, 0.1)

def add_obj(name, bm, mat, parent=None):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(mat)
    if parent: o.parent = parent
    for p in o.data.polygons: p.use_smooth = True
    return o

def rounded_profile(w, h0, h1, r_top=0.16, r_bot=0.05, seg=5):
    """Cross-section (x, z) of the car body, counter-clockwise."""
    pts = []
    hw = w / 2
    # bottom right -> top right (rounded) -> top left -> bottom left
    pts.append((hw - r_bot, h0))
    for i in range(seg + 1):
        a = -math.pi / 2 + (math.pi / 2) * i / seg
        pts.append((hw - r_bot + r_bot * math.cos(a), h0 + r_bot + r_bot * math.sin(a)))
    for i in range(seg + 1):
        a = 0 + (math.pi / 2) * i / seg
        pts.append((hw - r_top + r_top * math.cos(a), h1 - r_top + r_top * math.sin(a)))
    for i in range(seg + 1):
        a = math.pi / 2 + (math.pi / 2) * i / seg
        pts.append((-hw + r_top + r_top * math.cos(a), h1 - r_top + r_top * math.sin(a)))
    for i in range(seg + 1):
        a = math.pi + (math.pi / 2) * i / seg
        pts.append((-hw + r_bot + r_bot * math.cos(a), h0 + r_bot + r_bot * math.sin(a)))
    return pts

def loft(name, prof_fn, ys, mat, parent=None):
    """Loft cross-sections prof_fn(y) placed at Blender Y positions ys (capped)."""
    bm = bmesh.new()
    rings = []
    for y in ys:
        ring = [bm.verts.new((x, y, z)) for (x, z) in prof_fn(y)]
        rings.append(ring)
    n = len(rings[0])
    for a, b in zip(rings, rings[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return add_obj(name, bm, mat, parent)

def box(name, size, loc, mat, parent=None, bevel=0.0):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    bmesh.ops.translate(bm, vec=loc, verts=bm.verts)
    if bevel:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=2, affect='EDGES')
    o = add_obj(name, bm, mat, parent)
    for p in o.data.polygons: p.use_smooth = bevel > 0
    return o

def cyl(name, r, depth, loc, mat, parent=None, axis='X', seg=16):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r, radius2=r, depth=depth)
    if axis == 'X':
        bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=__import__('mathutils').Matrix.Rotation(math.pi / 2, 3, 'Y'))
    bmesh.ops.translate(bm, vec=loc, verts=bm.verts)
    return add_obj(name, bm, mat, parent)

def build_car(lead):
    root = bpy.data.objects.new("TrainLead" if lead else "TrainCar", None)
    bpy.context.collection.objects.link(root)
    half = L / 2
    # Blender Y = -glTF Z, so front (+Z in web) is Blender -Y
    front_y, back_y = -half, half
    prof = rounded_profile(W, H0, H1)

    if lead:
        # nose: taper the upper part over the front 0.35
        def nose(y):
            t = max(0.0, min(1.0, (-y - (half - 0.38)) / 0.38))   # 0 behind nose, 1 at tip
            k = 1 - 0.22 * t * t
            top = H1 - 0.22 * t * t
            return rounded_profile(W * k, H0, top, r_top=0.16 + 0.06 * t, r_bot=0.05)
        ys = [back_y] + [-(half - 0.38) - 0.38 * i / 6 for i in range(7)]
        ys = sorted(set(ys), reverse=True)
        body = loft("Body", nose, ys, M['Body'], root)
    else:
        body = loft("Body", lambda y: prof, [back_y, front_y], M['Body'], root)

    # window band both sides + doors
    for sx in (-1, 1):
        x = sx * (W / 2 + 0.003)
        box("Glass", (0.01, L - (0.75 if lead else 0.35), 0.22), (x, 0.08 if lead else 0, 0.66), M['Glass'], root)
        box("Stripe", (0.012, L - 0.12, 0.05), (x, 0, 0.42), M['Stripe'], root)
        for dy in (-0.42, 0.42):
            box("Door", (0.012, 0.26, 0.56), (x * 1.001, dy + (0.06 if lead else 0), 0.5), M['Door'], root)
            box("DoorGlass", (0.014, 0.18, 0.2), (x * 1.002, dy + (0.06 if lead else 0), 0.66), M['Glass'], root)
    # roof + equipment
    box("Roof", (W * 0.7, L - 0.3, 0.05), (0, 0, H1 - 0.005), M['Roof'], root, bevel=0.02)
    box("RoofUnit", (0.36, 0.5, 0.08), (0, 0.25, H1 + 0.04), M['Roof'], root, bevel=0.02)
    if lead:
        # pantograph
        box("PantoBase", (0.3, 0.2, 0.03), (0, -0.25, H1 + 0.03), M['Dark'], root)
        arm1 = box("PantoArm", (0.02, 0.02, 0.3), (0, -0.25, H1 + 0.17), M['Metal'], root); arm1.rotation_euler[0] = 0.5
        box("PantoHead", (0.34, 0.04, 0.02), (0, -0.33, H1 + 0.3), M['Metal'], root)
        # windscreen + lamps + coupler
        ws = box("Windscreen", (W * 0.62, 0.02, 0.26), (0, front_y - 0.004, 0.66), M['Glass'], root)
        ws.rotation_euler[0] = -0.45
        for sx in (-0.25, 0.25):
            box("Lamp", (0.09, 0.02, 0.05), (sx, front_y - 0.002, 0.36), M['Lamp'], root, bevel=0.01)
            box("TailLamp", (0.05, 0.02, 0.04), (sx, back_y + 0.002, 0.36), M['TailLamp'], root)
        box("Skirt", (W * 0.82, 0.08, 0.12), (0, front_y + 0.03, 0.2), M['Dark'], root, bevel=0.02)
    # underframe + bogies + wheels
    box("Underframe", (W * 0.86, L - 0.5, 0.08), (0, 0, H0 + 0.01), M['Dark'], root)
    for by in (-(half - 0.4), half - 0.4):
        box("Bogie", (0.56, 0.5, 0.1), (0, by, 0.13), M['Dark'], root, bevel=0.02)
        for wy in (-0.16, 0.16):
            for sx in (-1, 1):
                cyl("Wheel", 0.085, 0.05, (sx * 0.25, by + wy, 0.085), M['Metal'], root)
    # hoses between cars
    box("Gangway", (0.5, 0.06, 0.6), (0, back_y + 0.02, 0.55), M['Dark'], root)
    if not lead:
        box("Gangway2", (0.5, 0.06, 0.6), (0, front_y - 0.02, 0.55), M['Dark'], root)
    return root

def export(root, path):
    bpy.ops.object.select_all(action='DESELECT')
    root.select_set(True)
    for c in root.children_recursive: c.select_set(True)
    bpy.context.view_layer.objects.active = root
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=True, export_yup=True)

clear_scene()
mats()
lead = build_car(True)
car = build_car(False)
car.location.x = 1.5
os.makedirs(OUT, exist_ok=True)
car.location.x = 0
export(lead, os.path.join(OUT, "train_lead.glb"))
export(car, os.path.join(OUT, "train_car.glb"))
car.location.x = 1.5  # keep both visible side by side in Blender
result = {"ok": True, "files": [os.path.join(OUT, f) for f in ("train_lead.glb", "train_car.glb")],
          "objects": len(bpy.data.objects)}
