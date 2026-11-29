extends SceneTree
# GDK:TEST — live multiplayer session proof (NET.SESSION-PROOF).
# Spawns a real dedicated server and a real bot client as SEPARATE headless
# OS processes over the real ENet transport, waits for the session evidence
# files, and passes only when the client reports a replicated score and the
# server reports it actually hosted a peer.
# Run: godot --headless --path <project> --script tests/gdk_net_session.gd

const TIMEOUT_CLIENT_S := 50.0
const TIMEOUT_SERVER_S := 40.0

var failures := 0


func _initialize() -> void:
	var exe := OS.get_executable_path()
	var proj := ProjectSettings.globalize_path("res://")
	var evdir := proj + "gate-reports/net-session"
	DirAccess.make_dir_recursive_absolute(evdir)
	for fn in ["client-result.txt", "server-result.txt"]:
		var p: String = evdir + "/" + fn
		if FileAccess.file_exists(p):
			DirAccess.remove_absolute(p)

	print("GDK:TEST session: spawning dedicated server...")
	var s_pid := OS.create_process(exe, ["--headless", "--path", proj, "--", "--server", "--session-seconds", "30"])
	if s_pid == 0:
		print("GDK:FAIL session: could not spawn server process")
		quit(1)
		return
	OS.delay_msec(1500)  # let the server bind the port before the client dials
	print("GDK:TEST session: spawning bot client...")
	var c_pid := OS.create_process(exe, ["--headless", "--path", proj, "--", "--client", "--bot"])
	if c_pid == 0:
		print("GDK:FAIL session: could not spawn client process")
		OS.kill(s_pid)
		quit(1)
		return

	# wait for the client's evidence (connect -> collect -> score replicates)
	var client_line := ""
	var waited := 0.0
	while waited < TIMEOUT_CLIENT_S * 1000.0:
		OS.delay_msec(500)
		waited += 500
		var f := FileAccess.open(evdir + "/client-result.txt", FileAccess.READ)
		if f:
			client_line = f.get_line()
			break
	if not client_line.begins_with("PASS"):
		print("GDK:FAIL session: client never replicated an authoritative score (%.0f s)" % (waited / 1000.0))
		OS.kill(c_pid)
		OS.kill(s_pid)
		print("GDK:NET-SESSION-FAIL")
		quit(1)
		return
	print("GDK:OK session client: %s" % client_line)

	# wait for the server's evidence (it ends when the client disconnects)
	var server_line := ""
	waited = 0.0
	while waited < TIMEOUT_SERVER_S * 1000.0:
		OS.delay_msec(500)
		waited += 500
		var f := FileAccess.open(evdir + "/server-result.txt", FileAccess.READ)
		if f:
			server_line = f.get_line()
			break
	if server_line.find("peers_seen=true") < 0:
		print("GDK:FAIL session: server never hosted a peer")
		# kill spawned processes on EVERY failure path — orphans hold port
		# 7777 and poison the next session run
		OS.kill(s_pid)
		OS.kill(c_pid)
		print("GDK:NET-SESSION-FAIL")
		quit(1)
		return
	print("GDK:OK session server: %s" % server_line)
	print("GDK:NET-SESSION-PASS")
	quit(0)
