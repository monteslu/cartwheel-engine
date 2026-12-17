# CPU-only control for the reviewer.
extends Node2D
var x := -1000
var y := 0
var surface := 0
var swimming := 0
var gate := 0
var depth := 0
var tick := 0

func wave(length_m: float) -> float:
    var k := TAU / length_m
    return sin(k * x / 1000.0 - sqrt(9.81 * k) * tick / 60.0)

func _physics_process(_delta):
    var prev := x
    tick += 1
    x += 50 * (int(Input.is_action_pressed("ui_right")) - int(Input.is_action_pressed("ui_left")))
    surface = roundi(120 * wave(5) + 40 * wave(2.3))
    swimming = int(x >= 0)
    if not swimming:
        depth = 0
        y = 0
        return
    depth = clampi(depth + (50 if Input.is_action_pressed("ui_accept") else -50), 0, 1500)
    y = surface - depth
    if prev < 4000 and x >= 4000 and y >= -2000 and y <= -1000:
        gate += 1
