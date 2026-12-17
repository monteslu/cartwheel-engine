extends Node2D

var p1 := 0
var p2 := 0
var turn := 1
var score1 := 0
var score2 := 0
var cursor := 0
var previous := {}

func _ready():
    var path := OS.get_environment("PLACEMENT_SAVE")
    if not path.is_empty():
        var values := FileAccess.get_file_as_string(path).strip_edges().split(" ",false)
        p1 = values[0].to_int()
        p2 = values[1].to_int()
        turn = values[2].to_int()
        score1 = values[3].to_int()
        score2 = values[4].to_int()
        cursor = values[5].to_int()

func _physics_process(_delta):
    queue_redraw()
    var pressed := {}
    for action in ["ui_left","ui_right","ui_accept","ui_cancel","ui_home"]:
        var held := Input.is_action_pressed(action)
        if held and not previous.get(action,false): pressed[action] = true
        previous[action] = held
    if pressed.has("ui_left") and cursor > 0: cursor -= 1
    if pressed.has("ui_right") and cursor < 8: cursor += 1
    var bit := 1 << cursor
    if not pressed.has("ui_accept") or ((p1 | p2) & bit): return
    if turn == 1:
        p1 |= bit
        score1 += cursor + 1
    else:
        p2 |= bit
        score2 += cursor + 1
    turn = 3 - turn

func _draw():
    var a := Color("ff723d")
    var b := Color("27ecd5")
    draw_rect(Rect2(100,250,18*score1,32),a)
    draw_rect(Rect2(1820-18*score2,250,18*score2,32),b)
    for i in 9:
        var bit := 1 << i
        draw_rect(Rect2(100+192*i,450,184,184),a if p1 & bit else b if p2 & bit else Color("405472"))
    draw_rect(Rect2(100+192*cursor,655,184,22),a if turn==1 else b)
