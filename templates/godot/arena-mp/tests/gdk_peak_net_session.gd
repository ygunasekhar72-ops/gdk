extends SceneTree
# GDK:TEST — multiplayer+security peak session (PEAK.HOSTILE-SESSION /
# PEAK.FLOOD-RESILIENCE). Spawns a dedicated server, an INNOCENT bot client,
# and a HOSTILE client that attacks over the real wire (forged fields,
# replayed seqs, garbage shapes, flood bursts) while also playing legally.
# Passes only when: the innocent client replicates an authoritative score,
# the hostile client gets kicked by the rate limiter, and the server hosted
# peers and recorded the kick — all cross-verified from evidence files.
# Run: godot --headless --path <project> --script tests/gdk_peak_net_session.gd

const TIMEOUT_CLIENT_S := 50.0
const TIMEOUT_SERVER_S := 40.0


func _initialize() -> void:
	var exe := OS.get_executable_path()
	var proj := ProjectSettings.globalize_path("res://")
	var evdir := proj + "gate-reports/net-session"
	DirAccess.make_dir_recursive_absolute(evdir)
	for fn in ["client-result.txt", "attacker-result.txt", "server-result.txt"]:
		var p: String = evdir + "/" + fn
		if FileAccess.file_exists(p):
			DirAccess.remove_absolute(p)

	print("GDK:TEST peak-session: spawning dedicated server...")
	var s_pid := OS.create_process(exe, ["--headless", "--path", proj, "--", "--server", "--session-seconds", "35"])
	if s_pid == 0:
		print("GDK:FAIL peak-session: could not spawn server process")
		quit(1)
		return
	OS.delay_msec(1500)  # let the server bind the port
	print("GDK:TEST peak-session: spawning innocent bot client...")
	var c_pid := OS.create_process(exe, ["--headless", "--path", proj, "--", "--client", "--bot"])
	print("GDK:TEST peak-session: spawning hostile attacker client...")
	var a_pid := OS.create_process(exe, ["--headless", "--path", proj, "--", "--client", "--attacker"])
	if c_pid == 0 or a_pid == 0:
		print("GDK:FAIL peak-session: could not spawn client processes")
		OS.kill(s_pid)
		quit(1)
		return

	var innocent := _wait_for_file(evdir + "/client-result.txt", TIMEOUT_CLIENT_S)
	if innocent == "" or innocent.begins_with("FAIL"):
		print("GDK:FAIL peak-session: innocent client never completed under attack (%s)" % innocent)
		_finish(s_pid, c_pid, a_pid, false)
		return
	print("GDK:OK peak-session innocent: %s" % innocent)

	var attacker := _wait_for_file(evdir + "/attacker-result.txt", TIMEOUT_CLIENT_S)
	if attacker == "" or attacker.find("KICKED") < 0:
		print("GDK:FAIL peak-session: the flooder was never kicked (%s)" % attacker)
		_finish(s_pid, c_pid, a_pid, false)
		return
	print("GDK:OK peak-session attacker: %s" % attacker)

	var server := _wait_for_file(evdir + "/server-result.txt", TIMEOUT_SERVER_S)
	if server.find("peers_seen=true") < 0 or server.find("kicks=1") < 0:
		print("GDK:FAIL peak-session: server evidence wrong (%s)" % server)
		_finish(s_pid, c_pid, a_pid, false)
		return
	print("GDK:OK peak-session server: %s" % server)
	print("GDK:PEAK-SESSION-PASS")
	quit(0)


func _wait_for_file(path: String, timeout_s: float) -> String:
	var waited := 0.0
	while waited < timeout_s * 1000.0:
		OS.delay_msec(500)
		waited += 500
		var f := FileAccess.open(path, FileAccess.READ)
		if f:
			return f.get_line()
	return ""


func _finish(s_pid: int, c_pid: int, a_pid: int, passed: bool) -> void:
	if not passed:
		OS.kill(s_pid)
		OS.kill(c_pid)
		OS.kill(a_pid)
		print("GDK:PEAK-SESSION-FAIL")
		quit(1)
