extends Node2D

var seed := int(OS.get_environment("DUNGEON_SEED"))
var bot := OS.get_environment("DUNGEON_BOT") == "1"
var column := 3 + seed % 4
var start := 0
var key := -1 if OS.get_environment("DUNGEON_NO_KEY") == "1" else 16 + column
var exit := 9
var cell := 0
var move := 0
var held := 0
var won := 0
var tick := 0
var rows := [0, 2 | (1 << (2*(column-1))), 0, 1 << (2*column), 0, 0, 0, 0]

func _get(field):
    if str(field).begins_with("row"):
        return rows[int(str(field).substr(3))]
    return null

func _physics_process(_delta):
    tick += 1
    move = 0
    if tick == 1 or won:
        return
    if bot:
        move = (2 if cell%8 < key%8 else 4) if not held else (1 if cell%8 > 1 else 3)
    else:
        var actions := ["ui_left","ui_right","ui_up","ui_down"]
        for i in range(4):
            if Input.is_action_pressed(actions[i]):
                move = i+1
    var next: int = cell + [0,-1,1,-8,8][move]
    if next < 0 or next >= 64 or abs(next%8-cell%8)>1 or ((rows[next>>3]>>(2*(next%8)))&3):
        return
    if next == exit and not held:
        return
    cell = next
    if cell == key:
        held = 1
    if cell == exit:
        won = 1
