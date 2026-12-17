extends Node2D

var p1 := 0
var p2 := 0
var turn := 1
var cursor := 0
var winner := 0

# The runner injects actions during the physics callback. Sample current
# levels here so transitions arrive in that tick on both engines.
var previous := {}

func _physics_process(_delta):
    var pressed := {}
    for action in ["ui_left","ui_right","ui_up","ui_down","ui_accept","ui_cancel"]:
        var held := Input.is_action_pressed(action)
        if held and not previous.get(action,false): pressed[action] = true
        previous[action] = held
    if pressed.has("ui_cancel"):
        p1 = 0
        p2 = 0
        turn = 1
        cursor = 0
        winner = 0
    if winner: return
    if pressed.has("ui_left") and cursor % 5: cursor -= 1
    if pressed.has("ui_right") and cursor % 5 < 4: cursor += 1
    if pressed.has("ui_up") and cursor >= 5: cursor -= 5
    if pressed.has("ui_down") and cursor < 20: cursor += 5
    var bit := 1 << cursor
    if not pressed.has("ui_accept") or ((p1 | p2) & bit): return
    if turn == 1: p1 |= bit
    else: p2 |= bit
    var pieces := p1 if turn == 1 else p2
    for direction in [Vector2i.RIGHT,Vector2i.DOWN,Vector2i(1,1),Vector2i(1,-1)]:
        var length := 1
        for sign in [-1,1]:
            var pos := Vector2i(cursor % 5, cursor / 5)
            while true:
                pos += direction * sign
                if not Rect2i(0,0,5,5).has_point(pos): break
                if not (pieces & (1 << (pos.x + 5 * pos.y))): break
                length += 1
        if length >= 4:
            winner = turn
            return
    turn = 3 - turn
