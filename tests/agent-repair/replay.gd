extends SceneTree

var game
var plan
var tick := 0
var cursor := 0

func _initialize():
    plan = JSON.parse_string(FileAccess.get_file_as_string(OS.get_cmdline_user_args()[0]))
    game = load(ProjectSettings.get_setting("application/run/main_scene")).instantiate()
    root.add_child(game)

func _physics_process(_delta):
    if tick > 0:
        var row := [tick, game.x, game.remaining, game.score]
        if "game.pickup" in plan.get("fields", []):
            row.append(game.pickup)
        print("TRACE ", JSON.stringify(row))
    if tick == plan.frames:
        game.set_physics_process(false)
        game.queue_free()
        quit()
        return true
    tick += 1
    if cursor < len(plan.input) and tick == plan.input[cursor].frame:
        var buttons = plan.input[cursor].get("buttons", [])
        for direction in ["left", "right"]:
            if direction in buttons:
                Input.action_press("ui_" + direction)
            else:
                Input.action_release("ui_" + direction)
        cursor += 1
    return false
