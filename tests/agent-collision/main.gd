extends Node2D

var x := 0
var y := 0
var speed := 96
var hits := 0
var wall := 0
var step_us := 0
var west := 300
var east := 340
var width := 3
var top := 140
var height := 80

func _physics_process(delta):
    if not step_us:
        if Input.is_action_pressed("ui_left"):
            speed = -speed
        x = 64 if speed > 0 else 576
        y = 139 if Input.is_action_pressed("ui_right") else 180
    step_us = roundi(delta * 1000000)
    if hits:
        return
    queue_redraw()
    x += speed
    if y < top or y > top + height:
        return
    for id in [1, 2]:
        var start := west if id == 1 else east
        if x >= start and x <= start + width:
            wall = id
            hits += 1
            return

func _draw():
    draw_set_transform(Vector2.ZERO, 0, Vector2(3, 3))
    draw_rect(Rect2(0, 0, 640, 360), Color("102038"))
    draw_rect(Rect2(west, top, width, height), Color("ffcd36"))
    draw_rect(Rect2(east, top, width, height), Color("ff705a"))
    draw_rect(Rect2(x, y, 1, 1), Color("27ecd5"))
