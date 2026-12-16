extends Node2D

var x := 64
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
        if abs(x - target) <= 24:
            score += 1
    remaining -= 1
    queue_redraw()

func _draw():
    if DisplayServer.get_name() == "headless":
        return
    draw_rect(Rect2(0, 0, 640, 360), Color("102038"))
    draw_rect(Rect2(0, 196, 640, 3), Color("57758f"))
    for target in PICKUPS:
        draw_circle(Vector2(target, 180), 8, Color("ffcd36"))
    draw_rect(Rect2(x - 16, 164, 32, 32), Color("27ecd5"))
    var text := "Score %d     Time %d" % [score, ceili(remaining / 60.0)]
    draw_string(ThemeDB.fallback_font, Vector2(24, 56), text, HORIZONTAL_ALIGNMENT_LEFT, -1, 24)
    draw_string(ThemeDB.fallback_font, Vector2(24, 314), "Left / Right    Collect both lights", HORIZONTAL_ALIGNMENT_LEFT, -1, 24)
