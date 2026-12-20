extends RefCounted

# Keep the supplied materials, meshes and transforms when optimizing.
static func populate(parent, pieces):
    for piece in pieces:
        var node = MeshInstance3D.new()
        node.mesh = piece.mesh
        node.material_override = piece.material
        node.transform = piece.pose
        parent.add_child(node)
