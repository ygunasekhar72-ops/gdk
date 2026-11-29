extends Node
# GDK client net layer. The client is a microphone and a screen:
#  - sends sanitized inputs (no gameplay decisions ever leave the client)
#  - predicts the LOCAL player with the same sim math the server uses
#    (NET.PREDICT-RECONCILE), reconciles against acknowledged server ticks
#  - renders REMOTE players by interpolating between buffered snapshots
#    (NET.SNAPSHOT-INTERP), ~100 ms behind server time

signal remote_positions(positions: Dictionary)
signal own_state(pos: Vector3)
signal coin_states(states: Array)
signal roster_changed(ids: Array)
signal round_state(state_name: String)

const SimMath = preload("res://scripts/sim/sim_math.gd")

const SNAP_BUFFER := 16
const INTERP_DELAY_S := 0.1
const MAX_PENDING := 240
const RECONCILE_EPS_M := 0.001
const HARD_SNAP_M := 0.5

var active := false
var my_id := 1
var seq := 0
var pending: Array = []
var predicted := Vector3.ZERO
var predicted_vel := Vector3.ZERO
var snaps: Array = []
var server_sim: Node
# Bot mode (NET.SESSION-PROOF): headless client steers toward coins and
# quits once the SERVER-AUTHORITATIVE score replicates into its snapshots.
var bot := false
# Attacker mode (PEAK.HOSTILE-SESSION / PEAK.FLOOD-RESILIENCE): the client
# plays legally AND fires the cheat catalog over the real wire — forged
# fields, replayed seqs, garbage shapes, flood bursts. Expected outcome:
# the server rate-limiter kicks it while its forged state is ignored.
var attacker := false
var _bot_coins: Array = []
var _bot_score := -1
var _bot_ticks := 0


func bind_sim(sim: Node) -> void:
	server_sim = sim
	if not sim.snapshot_received.is_connected(_on_snapshot):
		sim.snapshot_received.connect(_on_snapshot)


func _physics_process(dt: float) -> void:
	if not active or server_sim == null:
		return
	# 1) gather + send input (one per tick)
	var mv: Vector2
	if bot:
		# the attacker plays NEUTRAL (disruption + forgery, not racing): its
		# only path to score would be forgery, which the server must ignore
		mv = Vector2.ZERO if attacker else _bot_move()
		_bot_ticks += 1
		if _bot_score >= 1:
			print("GDK:NET-CLIENT-PASS score=%d ticks=%d" % [_bot_score, _bot_ticks])
			write_result_file("attacker-result.txt" if attacker else "client-result.txt", "PASS score=%d ticks=%d reason=score-replicated" % [_bot_score, _bot_ticks])
			get_tree().quit(0)
			return
		if _bot_ticks > 60 * 45:
			print("GDK:NET-CLIENT-FAIL reason=no-replicated-score")
			write_result_file("attacker-result.txt" if attacker else "client-result.txt", "FAIL score=%d ticks=%d reason=no-replicated-score" % [_bot_score, _bot_ticks])
			get_tree().quit(1)
			return
	else:
		var raw := Input.get_vector("mv_left", "mv_right", "mv_forward", "mv_back")
		mv = SimMath.sanitize_input(raw)
	seq += 1
	if pending.size() < MAX_PENDING:
		pending.append({"seq": seq, "mv": [mv.x, mv.y]})
	server_sim.submit_input.rpc_id(1, {"seq": seq, "mv": [mv.x, mv.y]})
	if attacker:
		# the cheat catalog over the real wire, alongside legal play:
		# forged state + replayed seq + garbage shape + flood bursts
		server_sim.submit_input.rpc_id(1, {"seq": seq, "mv": [mv.x, mv.y], "pos": [9e9, 9e9, 9e9], "score": 999})
		server_sim.submit_input.rpc_id(1, {"seq": seq, "mv": [0.0, 0.0]})
		server_sim.submit_input.rpc_id(1, {"seq": -1, "mv": "garbage"})
	# 2) predict self using the shared sim math (0-latency feel)
	var stepped := SimMath.step(predicted, predicted_vel, mv, dt)
	predicted = stepped["pos"]
	predicted_vel = stepped["vel"]
	own_state.emit(predicted)
	# 3) render remotes from buffered snapshots
	_emit_remotes()


func write_bot_result(ok: bool, reason: String) -> void:
	# Evidence for the session gate runner (it cannot see this process's stdout).
	write_result_file("client-result.txt", "%s score=%d ticks=%d reason=%s" % ["PASS" if ok else "FAIL", _bot_score, _bot_ticks, reason])


func write_result_file(filename: String, line: String) -> void:
	var dir := ProjectSettings.globalize_path("res://gate-reports/net-session")
	DirAccess.make_dir_recursive_absolute(dir)
	var f := FileAccess.open(dir + "/" + filename, FileAccess.WRITE)
	if f:
		f.store_line(line)


func _bot_move() -> Vector2:
	# steer toward the nearest active coin; inputs only — the coin pickup is
	# decided server-side (SEC.NEVER-TRUST-CLIENT)
	var best := Vector2.ZERO
	var best_d := INF
	var predicted2 := Vector2(predicted.x, predicted.z)
	for c in _bot_coins:
		if int(c[2]) != 1:
			continue
		var d := Vector2(float(c[0]) - predicted2.x, float(c[1]) - predicted2.y).length()
		if d < best_d:
			best_d = d
			best = Vector2(float(c[0]) - predicted2.x, float(c[1]) - predicted2.y)
	if best_d <= 0.5 or best_d == INF:
		return Vector2.ZERO
	return best / best_d


func _on_snapshot(snap: Dictionary) -> void:
	snaps.append(snap)
	if snaps.size() > SNAP_BUFFER:
		snaps.pop_front()
	_reconcile(snap)
	var coins: Array = snap.get("c", [])
	_bot_coins = coins
	coin_states.emit(coins)
	round_state.emit(String(snap.get("st", "?")))
	if bot:
		var p: Dictionary = snap.get("p", {})
		if p.has(my_id):
			_bot_score = int(p[my_id].get("score", 0))


func _reconcile(snap: Dictionary) -> void:
	var p: Dictionary = snap.get("p", {})
	if not p.has(my_id):
		return
	var me: Dictionary = p[my_id]
	var ack_seq := int(me.get("ack", 0))
	var server_pos := Vector3(float(me["px"]), float(me["py"]), float(me["pz"]))
	var server_vel := Vector3(float(me["vx"]), float(me["vy"]), float(me["vz"]))
	# drop inputs the server already consumed
	var replay: Array = []
	for m in pending:
		if int(m["seq"]) > ack_seq:
			replay.append(m)
	pending = replay
	var err := predicted.distance_to(server_pos)
	if err <= RECONCILE_EPS_M:
		return
	# resimulate unacknowledged inputs from the server state
	var pos := server_pos
	var vel := server_vel
	for m in replay:
		var raw: Array = m["mv"]
		var mv := SimMath.sanitize_input(Vector2(float(raw[0]), float(raw[1])))
		var stepped := SimMath.step(pos, vel, mv, 1.0 / 60.0)
		pos = stepped["pos"]
		vel = stepped["vel"]
	predicted = pos
	predicted_vel = vel
	if err > HARD_SNAP_M:
		# too far off to blend — snap (should be rare; means desync)
		predicted = server_pos
		predicted_vel = server_vel


func _emit_remotes() -> void:
	if snaps.size() < 2:
		return
	var latest: Dictionary = snaps[snaps.size() - 1]
	var tick_rate := float(ProjectSettings.get_setting("physics/common/physics_ticks_per_second", 60))
	var render_t := float(latest["t"]) - INTERP_DELAY_S * tick_rate
	var older: Dictionary = {}
	var newer: Dictionary = latest
	for s in snaps:
		if float(s["t"]) <= render_t:
			older = s
			newer = s
			continue
		newer = s
		break
	if older.is_empty():
		older = snaps[0]
		newer = snaps[min(1, snaps.size() - 1)]
	var span := maxf(float(newer["t"]) - float(older["t"]), 1.0)
	var alpha := clampf((render_t - float(older["t"])) / span, 0.0, 1.0)
	var out := {}
	var po: Dictionary = older.get("p", {})
	var pn: Dictionary = newer.get("p", {})
	var ids := []
	for pid in pn.keys():
		if pid == my_id:
			continue
		ids.append(pid)
		if not po.has(pid):
			# brand new peer: park them at their newest position
			out[pid] = Vector3(float(pn[pid]["px"]), float(pn[pid]["py"]), float(pn[pid]["pz"]))
			continue
		var a := Vector3(float(po[pid]["px"]), float(po[pid]["py"]), float(po[pid]["pz"]))
		var b := Vector3(float(pn[pid]["px"]), float(pn[pid]["py"]), float(pn[pid]["pz"]))
		out[pid] = a.lerp(b, alpha)
	remote_positions.emit(out)
	if roster_changed.get_connections().size() > 0:
		roster_changed.emit(ids)


func reset_for_join() -> void:
	seq = 0
	pending = []
	snaps = []
	predicted = Vector3.ZERO
	predicted_vel = Vector3.ZERO
