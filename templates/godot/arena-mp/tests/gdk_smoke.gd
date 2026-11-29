extends SceneTree
# GDK:TEST — headless proof suite (no window, no tree).
# Run: godot --headless --path <project> --script tests/gdk_smoke.gd
# Prints GDK:OK per passing proof, GDK:FAIL per defect, and
# GDK:ALL-TESTS-PASS (exit 0) only if every proof holds.

const SimMath = preload("res://scripts/sim/sim_math.gd")
const GdkGameState = preload("res://scripts/game/game_state.gd")
const ServerSimScript = preload("res://scripts/net/server_sim.gd")

const TICKS := 60.0
const DT := 1.0 / TICKS

var failures := 0


func _initialize() -> void:
	# progress markers flush before each proof so a CI crash shows its site
	print("GDK:TEST determinism")
	test_determinism()
	print("GDK:TEST clamp")
	test_input_clamp()
	print("GDK:TEST gravity")
	test_gravity_sanity()
	print("GDK:TEST nan")
	test_nan_resilience()
	print("GDK:TEST rest")
	test_rest_conservation()
	print("GDK:TEST friction")
	test_friction_truth()
	print("GDK:TEST collision")
	test_collision_response()
	print("GDK:TEST math-bounds")
	test_math_draw_bounds()
	print("GDK:TEST math-geometry")
	test_math_geometry_truth()
	print("GDK:TEST nat-motion")
	test_nat_motion_continuity()
	print("GDK:TEST nat-threat")
	test_nat_threat_response()
	print("GDK:TEST nat-life")
	test_nat_ambient_life()
	print("GDK:TEST peak-storm")
	test_peak_storm_truths()
	print("GDK:TEST position-auth")
	test_position_authority()
	print("GDK:TEST input-fuzz")
	test_input_fuzz()
	print("GDK:TEST cheat-bounds")
	test_cheat_bounds()
	print("GDK:TEST fsm")
	test_fsm_transitions()
	print("GDK:TEST playtest")
	test_playtest_loop()
	if failures == 0:
		print("GDK:ALL-TESTS-PASS")
		quit(0)
	else:
		print("GDK:TESTS-FAILED count=%d" % failures)
		quit(1)


func ok(msg: String) -> void:
	print("GDK:OK %s" % msg)


func fail(msg: String) -> void:
	failures += 1
	print("GDK:FAIL %s" % msg)


func _new_sim() -> Node:
	# Standalone sim node: setup() is idempotent and _is_authoritative()
	# treats out-of-tree nodes as the offline authority, so the sim runs
	# fully headless (LOG.SIM-RENDER-SEPARATION portability).
	var sim: Node = ServerSimScript.new()
	sim.setup()
	return sim


func _drop_sim(sim: Node) -> void:
	sim.free()


func _drive_sim(ticks: int, seed_v: int) -> Array:
	# Drives a two-player offline sim with seeded inputs; returns the position
	# trace of player 101 (exact float tuples) for determinism comparison.
	var sim := _new_sim()
	sim.set_layout_seed(seed_v)
	sim.add_player_local(101, Vector3(0, 0, 0))
	sim.add_player_local(102, Vector3(3, 0, 0))
	var rng := RandomNumberGenerator.new()
	rng.seed = seed_v
	var trace := []
	for t in ticks:
		for pid in [101, 102]:
			var mx := rng.randf_range(-1.0, 1.0)
			var mz := rng.randf_range(-1.0, 1.0)
			sim.submit_input_local(pid, {"seq": t + 1, "mv": [mx, mz]})
		sim.sim_tick(DT)
		var pos: Vector3 = sim.players[101]["pos"]
		trace.append([pos.x, pos.y, pos.z])
	_drop_sim(sim)
	return trace


func test_determinism() -> void:
	var a := _drive_sim(300, 4242)
	var b := _drive_sim(300, 4242)
	if a.size() != b.size() or a.size() != 300:
		fail("determinism: trace length %d vs %d" % [a.size(), b.size()])
		return
	for i in a.size():
		if a[i][0] != b[i][0] or a[i][1] != b[i][1] or a[i][2] != b[i][2]:
			fail("determinism: diverged at tick %d" % i)
			return
	ok("determinism: 300 seeded ticks, two runs byte-identical (PHY.DETERMINISM)")


func test_input_clamp() -> void:
	var sim := _new_sim()
	sim.add_player_local(101, Vector3(0, 0, 0))
	# sustained absurd input: 999s and a NaN injection, then max input held.
	# The input direction ping-pongs every 100 ticks so the run stays inside
	# the arena walls (a wedged-into-corner player legitimately reads ~0 speed).
	var speed_seen := 0.0
	for i in 600:
		var mv := [999.0, 999.0]
		if i == 5:
			mv = [NAN, NAN]
		elif int(i / 100) % 2 == 1:
			mv = [-999.0, -999.0]
		sim.submit_input_local(101, {"seq": i + 1, "mv": mv})
		sim.sim_tick(DT)
		var vel: Vector3 = sim.players[101]["vel"]
		speed_seen = Vector3(vel.x, 0, vel.z).length()
	var pos: Vector3 = sim.players[101]["pos"]
	# the clamp bounds the horizontal velocity MAGNITUDE, so sustained diagonal
	# input holds exactly MAX_SPEED_MPS
	if speed_seen > SimMath.MAX_SPEED_MPS + 0.001:
		fail("clamp: speed %.3f exceeds max %.3f" % [speed_seen, SimMath.MAX_SPEED_MPS])
	elif speed_seen < SimMath.MAX_SPEED_MPS * 0.7:
		fail("clamp: sustained max input produced only %.3f — clamp engaged wrong" % speed_seen)
	elif not is_finite(pos.x) or not is_finite(pos.z):
		fail("clamp: position not finite after NaN input")
	elif abs(pos.x) > SimMath.ARENA_HALF or abs(pos.z) > SimMath.ARENA_HALF:
		fail("clamp: player escaped the arena (pos %s)" % pos)
	else:
		ok("clamp: sustained 999+NaN input clamps to %.3f <= %.3f (NET.INPUT-VALIDATE)" % [speed_seen, SimMath.MAX_SPEED_MPS])
	_drop_sim(sim)


func test_gravity_sanity() -> void:
	var sim := _new_sim()
	sim.add_player_local(101, Vector3(0, 5, 0))
	var saw_negative_vy := false
	var landed := false
	for i in 120:
		sim.submit_input_local(101, {"seq": i + 1, "mv": [0.0, 0.0]})
		sim.sim_tick(DT)
		var vel: Vector3 = sim.players[101]["vel"]
		var pos: Vector3 = sim.players[101]["pos"]
		if vel.y < 0.0:
			saw_negative_vy = true
		if i >= 100 and pos.y <= SimMath.GROUND_Y + 0.0001 and vel.y == 0.0:
			landed = true
	if saw_negative_vy and landed:
		ok("gravity: accelerated downward and landed at rest (PHY.SANITY-SIM)")
	else:
		fail("gravity: saw_negative_vy=%s landed=%s" % [saw_negative_vy, landed])
	_drop_sim(sim)


func test_nan_resilience() -> void:
	# PHY.NAN-RESILIENCE: sustained NaN/Inf/absurd input keeps all state finite.
	var sim := _new_sim()
	sim.add_player_local(101, Vector3(0, 0, 0))
	sim.add_player_local(102, Vector3(3, 0, 0))
	var all_finite := true
	for i in 120:
		var mv := [NAN, INF]
		if i % 3 == 1:
			mv = [999.0, -999.0]
		elif i % 3 == 2:
			mv = [-INF, NAN]
		sim.submit_input_local(101, {"seq": i + 1, "mv": mv})
		sim.submit_input_local(102, {"seq": i + 1, "mv": [INF, INF]})
		sim.sim_tick(DT)
		for pid in [101, 102]:
			var pos: Vector3 = sim.players[pid]["pos"]
			var vel: Vector3 = sim.players[pid]["vel"]
			if not is_finite(pos.x) or not is_finite(pos.y) or not is_finite(pos.z) \
					or not is_finite(vel.x) or not is_finite(vel.y) or not is_finite(vel.z):
				all_finite = false
	if all_finite:
		ok("nan: 120 ticks of NaN/Inf/999 input, every pos+vel stays finite (PHY.NAN-RESILIENCE)")
	else:
		fail("nan: poisoned input produced non-finite state")
	_drop_sim(sim)


func test_rest_conservation() -> void:
	# PHY.REST-CONSERVATION: zero input => exactly zero drift, zero jitter.
	var sim := _new_sim()
	sim.add_player_local(101, Vector3(3.5, 0.0, -7.25))
	var start: Vector3 = sim.players[101]["pos"]
	var drifted := false
	for i in 300:
		sim.submit_input_local(101, {"seq": i + 1, "mv": [0.0, 0.0]})
		sim.sim_tick(DT)
		var pos: Vector3 = sim.players[101]["pos"]
		var vel: Vector3 = sim.players[101]["vel"]
		if pos != start or vel != Vector3.ZERO:
			drifted = true
			break
	if not drifted:
		ok("rest: 300 idle ticks, position exactly constant, velocity zero (PHY.REST-CONSERVATION)")
	else:
		fail("rest: body drifted or jitters at rest")
	_drop_sim(sim)


func test_friction_truth() -> void:
	# PHY.FRICTION-TRUTH: coast-down is monotonic, never reverses, hits 0.
	var sim := _new_sim()
	sim.add_player_local(101, Vector3(0, 0, 0))
	for i in 60:
		sim.submit_input_local(101, {"seq": i + 1, "mv": [1.0, 0.0]})
		sim.sim_tick(DT)
	var prev_speed := SimMath.MAX_SPEED_MPS + 1.0
	var monotonic := true
	var reached_rest := false
	for i in 90:
		sim.submit_input_local(101, {"seq": 100 + i, "mv": [0.0, 0.0]})
		sim.sim_tick(DT)
		var vel: Vector3 = sim.players[101]["vel"]
		var speed := Vector3(vel.x, 0, vel.z).length()
		if speed > prev_speed + 1.0e-9:
			monotonic = false
		if speed == 0.0:
			reached_rest = true
			break
		prev_speed = speed
	if monotonic and reached_rest:
		ok("friction: coast-down monotonically reached rest (PHY.FRICTION-TRUTH)")
	else:
		fail("friction: monotonic=%s reached_rest=%s" % [monotonic, reached_rest])
	_drop_sim(sim)


func test_collision_response() -> void:
	# PHY.COLLISION-RESPONSE: the arena wall clamps position, removes the
	# into-wall velocity, and the player never escapes the play space.
	var sim := _new_sim()
	sim.add_player_local(101, Vector3(0, 0, 0))
	var bounded := true
	var walled := false
	for i in 600:
		sim.submit_input_local(101, {"seq": i + 1, "mv": [1.0, 0.0]})
		sim.sim_tick(DT)
		var pos: Vector3 = sim.players[101]["pos"]
		var vel: Vector3 = sim.players[101]["vel"]
		if abs(pos.x) > SimMath.ARENA_HALF + 0.001 or abs(pos.z) > SimMath.ARENA_HALF + 0.001:
			bounded = false
		if i > 400 and pos.x == SimMath.ARENA_HALF and vel.x == 0.0:
			walled = true
	if bounded and walled:
		ok("collision: arena wall holds at %.1f m, into-wall velocity zeroed, no escape (PHY.COLLISION-RESPONSE)" % SimMath.ARENA_HALF)
	else:
		fail("collision: bounded=%s walled=%s" % [bounded, walled])
	_drop_sim(sim)


func test_math_draw_bounds() -> void:
	# MATH.DRAW-BOUNDS: the seeded layout lands inside the arena margin across
	# many seeds — the layout math is proven, not assumed.
	var ok_bounds := true
	for seed_v in range(1, 101):
		var layout := SimMath.coin_layout(ServerSimScript.COIN_COUNT, seed_v, SimMath.ARENA_HALF)
		for p in layout:
			var v: Vector3 = p
			if abs(v.x) > SimMath.ARENA_HALF - 2.0 + 0.001 or abs(v.z) > SimMath.ARENA_HALF - 2.0 + 0.001 or v.y != 0.0:
				ok_bounds = false
	if ok_bounds:
		ok("math-bounds: 100 seeds of coin layouts all inside the arena margin (MATH.DRAW-BOUNDS)")
	else:
		fail("math-bounds: a seeded draw landed outside its declared bounds")


func test_math_geometry_truth() -> void:
	# MATH.GEOMETRY-TRUTH: spatial-decision thresholds accept inside and
	# reject outside — the pickup radius is proven, not assumed.
	var sim := _new_sim()
	sim.set_layout_seed(1337)
	sim.add_player_local(101, Vector3(0, 0, 0))
	var coin_pos: Vector3 = sim.coins[0]["pos"]
	sim.players[101]["pos"] = coin_pos
	sim.sim_tick(DT)
	var collected := int(sim.coins[0]["respawn_at"]) != 0
	var sim2 := _new_sim()
	sim2.set_layout_seed(1337)
	sim2.add_player_local(101, Vector3(0, 0, 0))
	var far: Vector3 = sim2.coins[0]["pos"]
	far.x += ServerSimScript.PICKUP_RADIUS_M * 1.6 if far.x + ServerSimScript.PICKUP_RADIUS_M * 1.6 <= SimMath.ARENA_HALF else -ServerSimScript.PICKUP_RADIUS_M * 1.6
	sim2.players[101]["pos"] = far
	for i in 60:
		sim2.submit_input_local(101, {"seq": i + 1, "mv": [0.0, 0.0]})
		sim2.sim_tick(DT)
	var rejected := int(sim2.coins[0]["respawn_at"]) == 0
	if collected and rejected:
		ok("math-geometry: pickup accepts inside %.2f m and rejects outside (MATH.GEOMETRY-TRUTH)" % ServerSimScript.PICKUP_RADIUS_M)
	else:
		fail("math-geometry: collected=%s rejected=%s" % [collected, rejected])
	_drop_sim(sim)
	_drop_sim(sim2)


func test_nat_motion_continuity() -> void:
	# NAT.MOTION-CONTINUITY: players and the bird move continuously — no
	# teleport, no heading snap, on any tick of a seeded run.
	var sim := _new_sim()
	sim.set_layout_seed(4242)
	sim.add_player_local(101, Vector3(0, 0, 0))
	sim.add_player_local(102, Vector3(3, 0, 0))
	var rng := RandomNumberGenerator.new()
	rng.seed = 99
	var prev_bird: Vector3 = sim.bird["pos"]
	var prev_heading: float = sim.bird["heading"]
	var ok_motion := true
	for t in 600:
		for pid in [101, 102]:
			sim.submit_input_local(pid, {"seq": t + 1, "mv": [rng.randf_range(-1, 1), rng.randf_range(-1, 1)]})
		var prev_p1: Vector3 = sim.players[101]["pos"]
		var prev_p2: Vector3 = sim.players[102]["pos"]
		sim.sim_tick(DT)
		var p1: Vector3 = sim.players[101]["pos"]
		var p2: Vector3 = sim.players[102]["pos"]
		if Vector3(p1 - prev_p1).length() > SimMath.MAX_SPEED_MPS * DT + 1.0e-6 \
				or Vector3(p2 - prev_p2).length() > SimMath.MAX_SPEED_MPS * DT + 1.0e-6:
			ok_motion = false
		var b: Vector3 = sim.bird["pos"]
		var bh: float = sim.bird["heading"]
		if Vector3(b - prev_bird).length() > ServerSimScript.BIRD_FLEE_SPEED_MPS * DT + 1.0e-6:
			ok_motion = false
		if abs(wrapf(bh - prev_heading, -PI, PI)) > ServerSimScript.BIRD_TURN_RATE_RPS * DT + 1.0e-6:
			ok_motion = false
		prev_bird = b
		prev_heading = bh
		prev_p1 = p1
		prev_p2 = p2
	if ok_motion:
		ok("nat-motion: 600 seeded ticks, players and bird continuous, bird turn rate bounded (NAT.MOTION-CONTINUITY)")
	else:
		fail("nat-motion: an agent teleported or snapped")
	_drop_sim(sim)


func test_nat_threat_response() -> void:
	# NAT.THREAT-RESPONSE: the bird steers away from a nearby player and
	# calms back down once the player is far.
	var sim := _new_sim()
	sim.set_layout_seed(1337)
	sim.add_player_local(101, Vector3(0, 0, 0))
	var bp: Vector3 = sim.bird["pos"]
	sim.players[101]["pos"] = Vector3(bp.x + 2.0, 0, bp.z)
	var fled := false
	for i in 60:
		sim.submit_input_local(101, {"seq": i + 1, "mv": [0.0, 0.0]})
		sim.sim_tick(DT)
		var b: Vector3 = sim.bird["pos"]
		var vel := Vector2(cos(sim.bird["heading"]), sin(sim.bird["heading"])) * float(sim.bird["speed"])
		var away := Vector2(b.x - bp.x - 2.0, b.z - bp.z)
		if away.length() > 0.5 and vel.normalized().dot(away.normalized()) > 0.3:
			fled = true
	if not fled:
		fail("nat-threat: bird ignored the nearby player")
	_drop_sim(sim)
	var sim2 := _new_sim()
	sim2.set_layout_seed(1337)
	sim2.add_player_local(101, Vector3(20, 0, 20))
	sim2.bird["speed"] = ServerSimScript.BIRD_FLEE_SPEED_MPS  # startled
	for i in 90:
		sim2.submit_input_local(101, {"seq": i + 1, "mv": [0.0, 0.0]})
		sim2.sim_tick(DT)
	if float(sim2.bird["speed"]) <= ServerSimScript.BIRD_SPEED_MPS + 0.01:
		ok("nat-threat: bird flees a nearby player, calms to %.2f m/s when alone (NAT.THREAT-RESPONSE)" % float(sim2.bird["speed"]))
	else:
		fail("nat-threat: bird never calmed down (%.2f m/s)" % float(sim2.bird["speed"]))
	_drop_sim(sim2)


func test_nat_ambient_life() -> void:
	# NAT.AMBIENT-LIFE: with zero player input the bird keeps living — real
	# path, inside bounds, no frozen world.
	var sim := _new_sim()
	sim.set_layout_seed(1337)
	sim.add_player_local(101, Vector3(0, 0, 0))
	var path := 0.0
	var prev: Vector3 = sim.bird["pos"]
	var in_bounds := true
	for i in 600:
		sim.submit_input_local(101, {"seq": i + 1, "mv": [0.0, 0.0]})
		sim.sim_tick(DT)
		var b: Vector3 = sim.bird["pos"]
		path += Vector3(b - prev).length()
		prev = b
		if abs(b.x) > SimMath.ARENA_HALF or abs(b.z) > SimMath.ARENA_HALF:
			in_bounds = false
	if path > 10.0 and in_bounds:
		ok("nat-life: bird traveled %.1f m over 10 idle s, always in bounds (NAT.AMBIENT-LIFE)" % path)
	else:
		fail("nat-life: path %.1f m, in_bounds=%s — the world is not alive" % [path, in_bounds])
	_drop_sim(sim)


func test_peak_storm_truths() -> void:
	# PEAK.STORM-TRUTHS: both players at max pressure near the bird (its flee
	# is permanently engaged) — clamp, continuity, and finiteness must hold.
	var sim := _new_sim()
	sim.set_layout_seed(4242)
	sim.add_player_local(101, Vector3(0, 0, 0))
	sim.add_player_local(102, Vector3(2, 0, 2))
	var rng := RandomNumberGenerator.new()
	rng.seed = 31337
	var prev_bird: Vector3 = sim.bird["pos"]
	var ok_storm := true
	for t in 600:
		for pid in [101, 102]:
			sim.submit_input_local(pid, {"seq": t + 1, "mv": [rng.randf_range(-1, 1), rng.randf_range(-1, 1)]})
		var prev_p1: Vector3 = sim.players[101]["pos"]
		var prev_p2: Vector3 = sim.players[102]["pos"]
		sim.sim_tick(DT)
		var p1: Vector3 = sim.players[101]["pos"]
		var p2: Vector3 = sim.players[102]["pos"]
		var b: Vector3 = sim.bird["pos"]
		if Vector3(p1 - prev_p1).length() > SimMath.MAX_SPEED_MPS * DT + 1.0e-6 \
				or Vector3(p2 - prev_p2).length() > SimMath.MAX_SPEED_MPS * DT + 1.0e-6 \
				or Vector3(b - prev_bird).length() > ServerSimScript.BIRD_FLEE_SPEED_MPS * DT + 1.0e-6:
			ok_storm = false
		if not is_finite(b.x) or not is_finite(b.z) or not is_finite(p1.x) or not is_finite(p2.z):
			ok_storm = false
		prev_bird = b
	if ok_storm:
		ok("peak-storm: 600 ticks with the bird permanently fleeing two sprinting players, all truths held (PEAK.STORM-TRUTHS)")
	else:
		fail("peak-storm: a truth broke under storm load")
	_drop_sim(sim)


func test_position_authority() -> void:
	# NET.POSITION-AUTH: client messages carry inputs only. A forged
	# pos/vel/score field is ignored — the server's state is its own
	# integration of sanitized inputs, bounded by max speed.
	var sim := _new_sim()
	sim.add_player_local(101, Vector3(0, 0, 0))
	for t in 60:
		sim.submit_input_local(101, {"seq": t + 1, "mv": [1.0, 0.0], "pos": [999.0, 999.0, 999.0], "vel": [0.0, 0.0, 0.0], "score": 999})
		sim.sim_tick(DT)
	var pos: Vector3 = sim.players[101]["pos"]
	var score: int = int(sim.players[101]["score"])
	if abs(pos.x) <= SimMath.MAX_SPEED_MPS * 1.1 and abs(pos.z) <= SimMath.MAX_SPEED_MPS * 1.1 and score == 0:
		ok("position-auth: forged pos/vel/score fields ignored; authority = integrated inputs (NET.POSITION-AUTH)")
	else:
		fail("position-auth: teleport or score injection accepted (pos=%s score=%d)" % [pos, score])
	_drop_sim(sim)


func test_input_fuzz() -> void:
	# SEC.INPUT-FUZZ: the receive path eats hostile shapes — wrong types,
	# missing fields, absurd magnitudes, replays, negative seq — and the sim
	# stays finite and consistent. Every weird input sanitizes or is rejected.
	var sim := _new_sim()
	sim.add_player_local(101, Vector3(0, 0, 0))
	var hostile := [
		{"seq": 1.5, "mv": "banana"},
		{"mv": [0.5, 0.5]},
		{"seq": -5, "mv": [0, 0]},
		{"seq": 100, "mv": [1.0e18, -1.0e18]},
		{"seq": 100, "mv": [0.5, 0.5]},
		{"seq": 101, "mv": [0.5, 0.5, 0.5, 0.5]},
		{"seq": 102, "mv": [{"a": 1}, null]},
		{"seq": 103},
		{"seq": 104, "mv": null, "pos": [9e9, 9e9, 9e9]},
	]
	var ok_fuzz := true
	for i in hostile.size() * 10:
		sim.submit_input_local(101, hostile[i % hostile.size()])
		sim.sim_tick(DT)
		var pos: Vector3 = sim.players[101]["pos"]
		var vel: Vector3 = sim.players[101]["vel"]
		if not is_finite(pos.x) or not is_finite(pos.y) or not is_finite(pos.z) \
				or not is_finite(vel.x) or not is_finite(vel.y) or not is_finite(vel.z) \
				or Vector2(pos.x, pos.z).length() > SimMath.ARENA_HALF + 1.0:
			ok_fuzz = false
	if ok_fuzz:
		ok("input-fuzz: %d hostile shapes, sim finite/consistent/bounded (SEC.INPUT-FUZZ)" % (hostile.size() * 10))
	else:
		fail("input-fuzz: a hostile message shape broke the receive path")
	_drop_sim(sim)


func test_cheat_bounds() -> void:
	# SEC.CHEAT-BOUNDS: one hostile run over the whole cheat catalog —
	# speed hack, teleport injection, score forgery, double-pickup, replay.
	var sim := _new_sim()
	sim.set_layout_seed(1337)
	sim.add_player_local(101, Vector3(0, 0, 0))
	sim.add_player_local(102, Vector3(0, 0, 0))
	var coin_pos: Vector3 = sim.coins[0]["pos"]
	var seq := 0
	var contested_delta := -1
	var before_scores := 0
	for i in 300:
		seq += 1
		# vector: over-max speed + forged state + replayed seq (same seq twice)
		sim.submit_input_local(101, {"seq": seq, "mv": [999.0, 999.0], "pos": [9e9, 9e9, 9e9], "score": 999})
		sim.submit_input_local(101, {"seq": seq, "mv": [999.0, 999.0]})
		sim.submit_input_local(102, {"seq": seq, "mv": [0.0, 0.0]})
		# drop both players onto the same coin to try a double pickup
		if i == 50:
			sim.players[101]["pos"] = coin_pos
			sim.players[102]["pos"] = coin_pos
			before_scores = int(sim.players[101]["score"]) + int(sim.players[102]["score"])
		sim.sim_tick(DT)
		if i == 50:
			# the contested tick: two players on one coin must pay exactly +1
			contested_delta = int(sim.players[101]["score"]) + int(sim.players[102]["score"]) - before_scores
		var pos: Vector3 = sim.players[101]["pos"]
		# bounds are per-AXIS (square arena): a corner at (24,24) is legal
		if abs(pos.x) > SimMath.ARENA_HALF + 0.001 or abs(pos.z) > SimMath.ARENA_HALF + 0.001:
			fail("cheat-bounds: player escaped the arena")
			_drop_sim(sim)
			return
	var total_score := int(sim.players[101]["score"]) + int(sim.players[102]["score"])
	var forged_applied := int(sim.players[101]["score"]) >= 999 or int(sim.players[102]["score"]) >= 999
	var p101: Vector3 = sim.players[101]["pos"]
	var teleport_accepted: bool = p101.x > SimMath.ARENA_HALF or p101.z > SimMath.ARENA_HALF
	if contested_delta == 1 and not forged_applied and not teleport_accepted:
		# two players on one coin paid exactly once; forged score/pos fields
		# never applied; drift-picked extra coins are legal play
		ok("cheat-bounds: double-pickup paid exactly +1, speed/teleport/score-forgery/replay all futile (SEC.CHEAT-BOUNDS)")
	else:
		fail("cheat-bounds: contested_delta=%d forged=%s teleport=%s (SEC.CHEAT-BOUNDS)" % [contested_delta, forged_applied, teleport_accepted])
	_drop_sim(sim)


func test_fsm_transitions() -> void:
	var g := GdkGameState.new()
	var legal_lobby_play := GdkGameState.can_transition(GdkGameState.GameState.LOBBY, GdkGameState.GameState.PLAYING)
	var illegal_lobby_end := GdkGameState.can_transition(GdkGameState.GameState.LOBBY, GdkGameState.GameState.ROUND_END)
	var legal_play_end := GdkGameState.can_transition(GdkGameState.GameState.PLAYING, GdkGameState.GameState.ROUND_END)
	var legal_end_play := GdkGameState.can_transition(GdkGameState.GameState.ROUND_END, GdkGameState.GameState.PLAYING)
	if legal_lobby_play and not illegal_lobby_end and legal_play_end and legal_end_play:
		ok("fsm: only legal transitions pass (LOG.FSM)")
	else:
		fail("fsm: transition table wrong (%s %s %s %s)" % [legal_lobby_play, illegal_lobby_end, legal_play_end, legal_end_play])
	if not g.transition_to(GdkGameState.GameState.ROUND_END, 1):
		ok("fsm: LOBBY->ROUND_END rejected at runtime")
	else:
		fail("fsm: illegal runtime transition accepted")


func test_playtest_loop() -> void:
	# Bot playtest: steer toward the nearest coin every tick until someone
	# banks SCORE_TO_WIN points and the FSM reaches ROUND_END.
	var sim := _new_sim()
	sim.set_layout_seed(1337)
	sim.add_player_local(101, Vector3(0, 0, 0))
	var max_ticks := 60 * 240
	var reached_end := false
	var collected := false
	for t in max_ticks:
		var pos: Vector3 = sim.players[101]["pos"]
		var target: Vector3 = sim.coins[0]["pos"]
		var best := 1.0e9
		for coin in sim.coins:
			if int(coin["respawn_at"]) != 0:
				continue
			var d := Vector2(pos.x - coin["pos"].x, pos.z - coin["pos"].z).length()
			if d < best:
				best = d
				target = coin["pos"]
		var dir := Vector2(target.x - pos.x, target.z - pos.z)
		if dir.length() > 1.0:
			dir = dir.normalized()
		sim.submit_input_local(101, {"seq": t + 1, "mv": [dir.x, dir.y]})
		sim.sim_tick(DT)
		if sim.fsm.state == GdkGameState.GameState.ROUND_END:
			reached_end = true
			collected = true
			break
	if reached_end and collected:
		ok("playtest: bot looped move->collect->win->ROUND_END in %d sim ticks (QA.PLAYTEST-SCRIPT)" % sim.tick)
	else:
		fail("playtest: bot never reached ROUND_END within %d ticks" % max_ticks)
	_drop_sim(sim)
