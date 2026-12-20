extends Node3D

const Game = preload("res://game.gd")

func vec(v):
    return Vector3(v[0],v[1],v[2])

func shape(data):
    var mesh = ArrayMesh.new()
    var arrays = []
    arrays.resize(Mesh.ARRAY_MAX)
    var points = PackedVector3Array()
    var normals = PackedVector3Array()
    var colors = PackedColorArray()
    # Reverse each triangle for Godot's clockwise front face.
    for i in data.positions.size():
        var j = i + 2 - 2*(i%3)
        points.append(vec(data.positions[j]))
        normals.append(vec(data.normals[j]))
        var c = data.colors[j] if data.colors != null else [1,1,1]
        colors.append(Color(c[0],c[1],c[2]))
    arrays[Mesh.ARRAY_VERTEX] = points
    arrays[Mesh.ARRAY_NORMAL] = normals
    arrays[Mesh.ARRAY_COLOR] = colors
    mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES,arrays)
    return mesh

func _ready():
    var device = RenderingServer.get_video_adapter_name().to_lower()
    if "llvmpipe" in device or "softpipe" in device or "swiftshader" in device or "lavapipe" in device or not OS.get_environment("FOREST_GPU").to_lower() in device:
        push_error("Expected hardware rendering on selected adapter: " + device)
        get_tree().quit(2)
        return
    var data = JSON.parse_string(FileAccess.get_file_as_string("res://forest.json"))
    var meshes = data.shapes.map(shape)
    var materials = []
    var shader = Shader.new()
    shader.code = """
shader_type spatial;
render_mode unshaded, cull_disabled;
uniform vec3 tint;
varying vec3 world_normal;
void vertex(){
    world_normal=transpose(inverse(mat3(MODEL_MATRIX)))*NORMAL;
}
void fragment(){
    vec3 n=normalize(world_normal)*(FRONT_FACING?1.0:-1.0);
    vec3 hemi=mix(vec3(0.0802,0.1651,0.1651),vec3(1.0,0.8963,0.6376),0.5+0.5*n.y);
    vec3 sun=vec3(1.0,0.8469,0.5149)*max(0.0,dot(n,normalize(vec3(-4.0,3.0,-2.0))));
    vec3 diffuse=tint*COLOR.rgb*(1.6*hemi+2.3*sun)/PI;
    vec3 srgb=1.055*pow(max(diffuse,vec3(0.0)),vec3(1.0/2.4))-0.055;
    ALBEDO=mix(vec3(0.72941,0.85098,1.0),srgb,exp(-0.018*0.018*VERTEX.z*VERTEX.z));
}
"""
    for color in data.colors:
        var material = ShaderMaterial.new()
        material.shader = shader
        material.set_shader_parameter("tint",vec(color))
        materials.append(material)
    var pieces = []
    for row in data.pieces:
        var s = int(row[0])
        var m = int(row[1])
        var q = row[3]
        var basis = Basis(Quaternion(q[0],q[1],q[2],q[3]).normalized()) * Basis.from_scale(vec(row[4]))
        pieces.append({"mesh":meshes[s],"material":materials[m],"key":Vector2i(s,m),
            "pose":Transform3D(basis,vec(row[2]))})
    Game.populate(self,pieces)
    var camera = Camera3D.new()
    camera.fov = 66
    camera.near = 0.1
    camera.far = 175
    add_child(camera)
    run.call_deferred(camera)

func run(camera):
    var changes = JSON.parse_string(FileAccess.get_file_as_string("res://input.json"))
    var buttons = []
    var distance = 0
    var lateral = 0
    var size = get_viewport().size
    var report = {"device":RenderingServer.get_video_adapter_name(),"width":size.x,"height":size.y,
        "states":[],"calls":[],"ms":[]}
    for tick in range(-29,301):
        if changes.size() and changes[0].frame == tick:
            buttons = changes.pop_front().buttons
        var start = Time.get_ticks_usec()
        distance += int("up" in buttons)
        lateral += int("right" in buttons)-int("left" in buttons)
        var t = maxi(tick,0)
        camera.position = Vector3(lateral*0.022,3.2+sin(t*0.032),16-distance*0.24)
        camera.look_at(Vector3(sin(t*0.023)*4,5,-10-distance*0.24))
        camera.force_update_transform()
        RenderingServer.force_sync()
        # Compatibility GL finishes the frame without swapping buffers.
        RenderingServer.force_draw(false,1.0/60)
        var elapsed = Time.get_ticks_usec()-start
        if tick > 0:
            report.ms.append(elapsed/1000.0)
        if tick in [1,150,300]:
            report.states.append({"tick":tick,"distance":distance,"lateral":lateral})
            report.calls.append(RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_DRAW_CALLS_IN_FRAME))
            if OS.has_environment("FOREST_CAPTURE"):
                get_viewport().get_texture().get_image().save_png("res://%d.png" % tick)
    print("FOREST ",JSON.stringify(report))
    get_tree().quit()
