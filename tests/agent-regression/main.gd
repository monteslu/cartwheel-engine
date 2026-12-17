extends Node2D

var x := 64
var active := {}
var score := 0
var remaining := 600
const PICKUPS := [192, 448]

func _physics_process(_delta):
    if remaining == 0:
        return
    var right := int(Input.is_action_pressed("ui_right"))
    var left := int(Input.is_action_pressed("ui_left"))
    x = clampi(x + 4 * (right - left), 16, 624)
    for target in PICKUPS:
        var touching: bool = abs(x - target) <= 24
        if touching and not active.get(target, false):
            score += 1
        active[target] = touching
    remaining -= 1
    queue_redraw()

func _draw():
    if DisplayServer.get_name() == "headless":
        return
    draw_rect(Rect2(0, 0, 1920, 1080), Color("102038"))
    draw_rect(Rect2(0, 588, 1920, 9), Color("57758f"))
    for target in PICKUPS:
        draw_circle(Vector2(3 * target, 540), 24, Color("ffcd36"))
    draw_rect(Rect2(3 * x - 48, 492, 96, 96), Color("27ecd5"))
    var text := "Score %d     Time %d" % [score, ceili(remaining / 60.0)]
    draw_string(ThemeDB.fallback_font, Vector2(72, 168), text, HORIZONTAL_ALIGNMENT_LEFT, -1, 72)
    draw_string(ThemeDB.fallback_font, Vector2(72, 942), "Left / Right    Collect both lights", HORIZONTAL_ALIGNMENT_LEFT, -1, 72)
