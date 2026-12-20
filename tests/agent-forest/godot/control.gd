extends RefCounted

static func populate(parent, pieces):
    var batches = {}
    for piece in pieces:
        if not batches.has(piece.key):
            batches[piece.key] = []
        batches[piece.key].append(piece)
    for batch in batches.values():
        var group = MultiMesh.new()
        group.transform_format = MultiMesh.TRANSFORM_3D
        group.mesh = batch[0].mesh
        group.instance_count = batch.size()
        for i in batch.size():
            group.set_instance_transform(i, batch[i].pose)
        var node = MultiMeshInstance3D.new()
        node.multimesh = group
        node.material_override = batch[0].material
        parent.add_child(node)
