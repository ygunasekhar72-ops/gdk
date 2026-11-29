extends Node3D
# GDK arena main: wires roles (server / client) and dumb visuals.
# Rendering ONLY reads sim/net state (LOG.SIM-RENDER-SEPARATION).
#
# Run modes (user args after the engine arg separator):
#   godot --path . -- --server     dedicated authoritative server
#   godot --path . -- --host       server + local player
#   godot --path .                 client, joins 127.0.0.1:7777

const PlayerVisual := preload("res://scripts/player_visual.gd")

const SERVER_ADDR := "127.0.0.1"
const PORT := 7777

@onready var server_sim: Node = $ServerSim
@onready var client_net: Node = $ClientNet
@onready var players_root: Node3D = $Players
@onready var coins_root: Node3D = $Coins

var visuals: Dictionary = {}
var coin_nodes: Array = []
var own_visual: MeshInstance3D
var orbit_time: float = 0.0
var bird_visual: MeshInstance3D
var _visual_prev: Dictionary = {}
var _session_had_peer := false


func _process(delta: float) -> void:
	# Slow showcase orbit: the render proof needs live motion even with no
	# player input. Rendering-only — never touches sim/net state.
	orbit_time += delta
	var cam := get_node_or_null("Camera") as Camera3D
	if cam:
		cam.position = Vector3(sin(orbit_time * 0.4) * 26.0, 30.0, cos(orbit_time * 0.4) * 26.0)
		cam.look_at(Vector3.ZERO)
	# ambient life visuals: bird follows the sim bird, coins gently bob
	var sim := server_sim as Node
	if bird_visual and "bird" in sim:
		var b: Dictionary = sim.bird
		var bp: Vector3 = b["pos"]
		bird_visual.position = bp
		bird_visual.rotation.y = -float(b["heading"])
	var t := Time.get_ticks_msec() / 1000.0
	for cn in coin_nodes:
		(cn as MeshInstance3D).position.y = 0.6 + sin(t * 2.0) * 0.08


func _ready() -> void:
	_build_coin_visuals()
	var args := OS.get_cmdline_user_args()
	if args.has("--server"):
		var err: int = server_sim.host(PORT)
		if err == OK:
			print("GDK server listening on port %d" % PORT)
		else:
			push_error("GDK server failed to listen: %s" % err)
			return
		# Session-proof mode (NET.SESSION-PROOF): end the session when the last
		# client leaves, or after a fixed fallback, and leave an evidence file.
		if args.has("--session-seconds") or args.has("--session"):
			var secs := 30
			var si := args.find("--session-seconds")
			if si >= 0 and si + 1 < args.size():
				secs = int(args[si + 1])
			multiplayer.peer_connected.connect(func(_id: int) -> void: _session_had_peer = true)
			multiplayer.peer_disconnected.connect(func(_id: int) -> void: _end_session_if_empty())
			var timer := Timer.new()
			timer.wait_time = float(secs)
			timer.one_shot = true
			timer.timeout.connect(_end_session)
			add_child(timer)
			timer.start()
		return
	if args.has("--bot"):
		client_net.bot = true
	if args.has("--attacker"):
		client_net.attacker = true
		client_net.bot = true
	# client (or host-and-play): connect, then spawn visuals from snapshots
	client_net.bind_sim(server_sim)
	# a kicked client sees the server peer vanish — leave honest evidence
	multiplayer.peer_disconnected.connect(func(id: int) -> void:
		if client_net.bot and id == 1:
			client_net.write_result_file(
				"attacker-result.txt" if client_net.attacker else "client-result.txt",
				"KICKED reason=disconnected-by-server score=%d ticks=%d" % [client_net._bot_score, client_net._bot_ticks]
			)
			get_tree().quit(0)
	)
	client_net.remote_positions.connect(_on_remote_positions)
	client_net.own_state.connect(_on_own_state)
	client_net.coin_states.connect(_on_coin_states)
	client_net.roster_changed.connect(_on_roster)
	client_net.round_state.connect(_on_round_state)
	var peer := ENetMultiplayerPeer.new()
	var err2 := peer.create_client(SERVER_ADDR, PORT)
	if err2 != OK:
		push_error("GDK client failed to start: %s" % err2)
		return
	multiplayer.multiplayer_peer = peer
	multiplayer.connected_to_server.connect(_on_connected)
	multiplayer.connection_failed.connect(_on_connect_failed)
	print("GDK client connecting to %s:%d ..." % [SERVER_ADDR, PORT])


func _on_connected() -> void:
	client_net.my_id = multiplayer.get_unique_id()
	client_net.reset_for_join()
	client_net.active = true
	print("GDK connected as peer %d" % client_net.my_id)


func _on_connect_failed() -> void:
	push_error("GDK connection failed — is a server running on port %d?" % PORT)
	if client_net.bot:
		client_net.write_bot_result(false, "connect-failed")
		get_tree().quit(1)


func _end_session_if_empty() -> void:
	# The gate client quit (disconnect propagates here) — end early so the
	# proof gate does not wait out the full fallback timer.
	if _session_had_peer and multiplayer.get_peers().size() == 0:
		_end_session()


func _end_session() -> void:
	var dir := ProjectSettings.globalize_path("res://gate-reports/net-session")
	DirAccess.make_dir_recursive_absolute(dir)
	var f := FileAccess.open(dir + "/server-result.txt", FileAccess.WRITE)
	if f:
		f.store_line("peers_seen=%s kicks=%d msgs=%d max_strikes=%d" % [str(_session_had_peer), server_sim.kicks, server_sim.msgs_received, server_sim.max_strikes])
	print("GDK:NET-SERVER-OK peers_seen=%s kicks=%d msgs=%d max_strikes=%d" % [str(_session_had_peer), server_sim.kicks, server_sim.msgs_received, server_sim.max_strikes])
	get_tree().quit(0)


func _ensure_visual(pid: int) -> MeshInstance3D:
	if not visuals.has(pid):
		var v: MeshInstance3D = PlayerVisual.new()
		players_root.add_child(v)
		visuals[pid] = v
	return visuals[pid]


func _on_roster(ids: Array) -> void:
	for pid in ids:
		_ensure_visual(int(pid))
	for pid in visuals.keys():
		if not ids.has(pid):
			visuals[pid].queue_free()
			visuals.erase(int(pid))


func _on_remote_positions(positions: Dictionary) -> void:
	for pid in positions.keys():
		var v := _ensure_visual(int(pid))
		_face_movement(v, positions[pid])
		v.global_position = positions[pid]


func _on_own_state(pos: Vector3) -> void:
	if own_visual == null:
		own_visual = _ensure_visual(client_net.my_id)
	_face_movement(own_visual, pos)
	own_visual.global_position = pos


func _face_movement(v: MeshInstance3D, pos: Vector3) -> void:
	# NAT.MOTION-CONTINUITY (visual side): characters face where they go,
	# turning rate-limited instead of snapping. Render-only.
	var key := str(v.get_instance_id())
	if not _visual_prev.has(key):
		_visual_prev[key] = pos
		return
	var prev: Vector3 = _visual_prev[key]
	var delta := Vector2(pos.x - prev.x, pos.z - prev.z)
	if delta.length() > 0.05:
		var target_yaw := atan2(-delta.y, delta.x)
		v.rotation.y = lerp_angle(v.rotation.y, target_yaw, 0.2)
	_visual_prev[key] = pos


func _on_coin_states(states: Array) -> void:
	for i in mini(states.size(), coin_nodes.size()):
		var active_now: bool = int(states[i][2]) == 1
		var node := coin_nodes[i] as MeshInstance3D
		if node.visible != active_now:
			node.visible = active_now


func _on_round_state(_state_name: String) -> void:
	pass  # UI hook point (HUD shows round state)


func _build_coin_visuals() -> void:
	var sim := server_sim as Node
	sim.setup()
	var mesh := CylinderMesh.new()
	mesh.top_radius = 0.35
	mesh.bottom_radius = 0.35
	mesh.height = 0.12
	var mat := StandardMaterial3D.new()
	mat.albedo_color = Color(1.0, 0.85, 0.1)
	mesh.material = mat
	for coin in sim.coins:
		var n := MeshInstance3D.new()
		n.mesh = mesh
		var p: Vector3 = coin["pos"]
		n.global_position = Vector3(p.x, 0.6, p.z)
		coins_root.add_child(n)
		coin_nodes.append(n)
	# ambient bird visual (NAT.*): reads server_sim.bird every frame
	bird_visual = MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = Vector3(0.45, 0.22, 0.75)
	var bmat := StandardMaterial3D.new()
	bmat.albedo_color = Color(0.85, 0.72, 0.3)
	bm.material = bmat
	bird_visual.mesh = bm
	bird_visual.position.y = 2.5
	add_child(bird_visual)
