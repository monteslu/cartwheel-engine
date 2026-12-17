extends Node3D

var tick := 0

func _physics_process(_delta):
    tick += 1
    var frame := mini(tick, 48)
    var travel := clampf((frame - 18) / 14.0, 0.0, 1.0)
    $Lens.position = Vector3((13 - frame + 24 * travel) * 0.1, 0, 6 + 6 * travel)
    var offset := -0.003 if frame == 13 or frame == 37 else 0.003
    $Bracket.position = Vector3(0, 0, offset)
