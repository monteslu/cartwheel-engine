# Independent headless client for the same authoritative WebSocket match.
extends SceneTree

const UPDATE = 1
const READY = 3
const RESUMED = 4
const SYNCED = 6
const CAMERA = 8
const PLAYER = 9
const SELF_STATE = 10

var socket: WebSocketPeer
var ticket := PackedByteArray()
var slot := 0
var restored := PackedByteArray()
var camera: bool
var url: String

func check(ok: bool, why: String) -> bool:
    if not ok:
        printerr("arena peer failed at ", why)
        quit(1)
    return ok

func receive(allow_close := false) -> PackedByteArray:
    var deadline := Time.get_ticks_msec() + 10000
    while Time.get_ticks_msec() < deadline:
        socket.poll()
        if socket.get_available_packet_count() > 0:
            var packet := socket.get_packet()
            if not check(packet.size() >= 5, "header"):
                return PackedByteArray()
            return packet
        if socket.get_ready_state() == WebSocketPeer.STATE_CLOSED:
            if not allow_close:
                check(false, "unexpected disconnect")
            return PackedByteArray()
        OS.delay_msec(1)
    check(false, "timeout")
    return PackedByteArray()

func send(packet: PackedByteArray) -> bool:
    return check(socket.send(packet) == OK, "send")

func connect_peer(resume: bool) -> bool:
    socket = WebSocketPeer.new()
    if not check(socket.connect_to_url(url) == OK, "open"):
        return false
    var ready := receive()
    if not check(ready.size() == 5 and ready[0] == READY, "ticket request"):
        return false
    if not send(ticket if resume else PackedByteArray([0])):
        return false
    var hello := receive()
    var kind := CAMERA if camera else PLAYER
    if not check(hello.size() == 21 and hello[0] == (RESUMED if resume else kind), "identity"):
        return false
    if resume:
        if not check(hello.decode_u32(1) == slot, "changed slot"):
            return false
    slot = hello.decode_u32(1)
    ticket = hello.slice(5)
    restored.clear()
    if resume:
        while true:
            var packet := receive()
            if packet.is_empty():
                return false
            if packet[0] == SYNCED:
                break
            if camera and packet[0] == UPDATE:
                restored = packet.slice(9)
            elif not camera and packet[0] == SELF_STATE and packet.decode_u32(1) == slot:
                restored = packet.slice(17)
        if not check(restored.size() == 5, "resume snapshot"):
            return false

    return true

func _initialize():
    var args := OS.get_cmdline_user_args()
    var id := int(args[0])
    camera = id == 5
    url = "ws://127.0.0.1:" + args[1] + "/flag" + ("?spectate=1" if camera else "")
    while true:
        var line := OS.read_string_from_stdin(256)
        if line.is_empty():
            break
        var command: Dictionary = JSON.parse_string(line)
        if command.has("disconnect"):
            socket.close(-1)
            socket = null
            print(JSON.stringify({"offline":true}))
            continue
        var turn := int(command.round)
        if socket == null:
            if not connect_peer(command.resume):
                return
        var request := PackedByteArray([0x49,turn+1,0,0,0,id,turn,int(command.claim)])
        if camera and command.claim:
            if not send(request):
                return
            while not receive(true).is_empty():
                pass
            if not connect_peer(true):
                return
        var result := {"round":turn}
        if command.resume:
            if not check(restored[0] == turn - 1, "missed round"):
                return
            result.restored = Array(restored.slice(1))
        if not send(PackedByteArray([0,0,0,0]) if camera else request):
            return
        var synced := not camera
        if camera and command.claim and restored[0] == turn:
            result.scores = Array(restored.slice(1))
        while not synced or not result.has("scores"):
            var packet := receive()
            if packet.is_empty():
                return
            if camera and packet[0] == SYNCED:
                synced = true
            if packet[0] != (UPDATE if camera else SELF_STATE):
                continue
            var data := packet.slice(9 if camera else 17)
            if not check(data.size() == 5, "scoreboard"):
                return
            if data[0] != turn:
                continue
            if not camera:
                if not check(packet.decode_u32(1) == slot and packet.decode_u32(13) == turn + 1, "ack"):
                    return
            result.scores = Array(data.slice(1))
        print(JSON.stringify(result))
    quit()
