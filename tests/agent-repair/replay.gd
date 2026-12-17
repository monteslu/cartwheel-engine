extends SceneTree

var game
var plan
var tick := 0
var cursor := 0
var captures := PackedInt32Array()

func _initialize():
    plan = JSON.parse_string(FileAccess.get_file_as_string(OS.get_cmdline_user_args()[0]))
    captures = PackedInt32Array(plan.get("captures", []))
    # Only the recorded actions may drive a replay. Even a headless
    # runner can receive events from a connected controller.
    for action in ["ui_left", "ui_right", "ui_accept", "ui_up", "ui_down", "ui_cancel", "ui_home"]:
        InputMap.action_erase_events(action)
        Input.action_release(action)
    game = load(ProjectSettings.get_setting("application/run/main_scene")).instantiate()
    root.add_child(game)

func _physics_process(_delta):
    if tick > 0:
        var row := [tick]
        for field in plan.fields:
            row.append(game.get(field.trim_prefix("game.")))
        print("TRACE ", JSON.stringify(row))
    if tick in captures and OS.has_environment("RACE_SCREENSHOT"):
        var path := OS.get_environment("RACE_SCREENSHOT") + "." + str(tick) + ".png"
        if root.get_texture().get_image().save_png(path) != OK:
            quit(1)
            return true
    if tick == plan.frames:
        if OS.has_environment("RACE_SCREENSHOT"):
            root.get_texture().get_image().save_png(OS.get_environment("RACE_SCREENSHOT"))
        game.set_physics_process(false)
        game.queue_free()
        quit()
        return true
    tick += 1
    if cursor < len(plan.input) and tick == plan.input[cursor].frame:
        var buttons = plan.input[cursor].get("buttons", [])
        for direction in ["left", "right", "up", "down"]:
            if direction in buttons:
                Input.action_press("ui_" + direction)
            else:
                Input.action_release("ui_" + direction)
        if plan.get("app") in ["relay_jump", "tabletop", "placement", "swim"]:
            if "south" in buttons:
                Input.action_press("ui_accept")
            else:
                Input.action_release("ui_accept")
        if plan.get("app") in ["tabletop", "placement"]:
            if "east" in buttons:
                Input.action_press("ui_cancel")
            else:
                Input.action_release("ui_cancel")
        if plan.get("app") == "placement":
            if "north" in buttons:
                Input.action_press("ui_home")
            else:
                Input.action_release("ui_home")
        cursor += 1
    return false
