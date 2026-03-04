import json
import os
import time
import threading
import subprocess as _sp
from pathlib import Path
from queue import Queue, Empty

from flask import Flask, Response, jsonify, send_from_directory
from watchdog.observers import Observer
from watchdog.events import FileSystemEventHandler

app = Flask(__name__, static_folder="static")

TEAMS_DIR = Path.home() / ".claude" / "teams"
TASKS_DIR = Path.home() / ".claude" / "tasks"

# --- SSE Queue & Debounce ---

_event_queue: Queue = Queue()
_last_push: float = 0.0
_DEBOUNCE_S = 0.5
_server_start = time.time()


# --- File Watcher ---

class ChangeHandler(FileSystemEventHandler):
    def on_any_event(self, event):
        if event.is_directory:
            return
        src = event.src_path
        # Classify event type by path
        if "/tasks/" in src and src.endswith(".json"):
            event_type = "task_changed"
        elif "/inboxes/" in src and src.endswith(".json"):
            event_type = "message_new"
        elif src.endswith("config.json"):
            event_type = "team_changed"
        else:
            event_type = "update"
        _event_queue.put((time.time(), event_type))


def start_watcher():
    handler = ChangeHandler()
    observer = Observer()
    watched = 0
    for path in (TEAMS_DIR, TASKS_DIR):
        if path.exists():
            observer.schedule(handler, str(path), recursive=True)
            watched += 1
    if watched == 0:
        print(f"[WARNING] No watch dirs found: {TEAMS_DIR}, {TASKS_DIR}")
    observer.start()


threading.Thread(target=start_watcher, daemon=True).start()


# --- Data Helpers ---

def load_json(path: Path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def load_tasks(team_name: str) -> list:
    task_dir = TASKS_DIR / team_name
    if not task_dir.exists():
        return []
    tasks = []
    for f in task_dir.glob("*.json"):
        data = load_json(f)
        if data is not None:
            tasks.append(data)
    return tasks


def is_idle_notification(msg: dict) -> bool:
    text = msg.get("text", "")
    if not isinstance(text, str):
        return False
    if '"type":"idle_notification"' in text or '"type": "idle_notification"' in text:
        return True
    try:
        parsed = json.loads(text)
        return parsed.get("type") == "idle_notification"
    except Exception:
        return False


def load_messages(team_name: str) -> list:
    inbox_dir = TEAMS_DIR / team_name / "inboxes"
    if not inbox_dir.exists():
        return []
    messages = []
    for f in inbox_dir.glob("*.json"):
        data = load_json(f)
        if not isinstance(data, list):
            continue
        for msg in data:
            if not is_idle_notification(msg):
                messages.append(msg)
    messages.sort(key=lambda m: m.get("timestamp", ""), reverse=True)
    return messages[:50]


def load_all_teams() -> dict:
    if not TEAMS_DIR.exists():
        return {}
    teams = {}
    for team_dir in TEAMS_DIR.iterdir():
        if not team_dir.is_dir():
            continue
        config_path = team_dir / "config.json"
        config = load_json(config_path) or {}
        name = team_dir.name
        teams[name] = {
            "config": config,
            "tasks": load_tasks(name),
            "messages": load_messages(name),
        }
    return teams


# --- Overview / Health / Sessions Helpers ---

def load_overview() -> list:
    if not TEAMS_DIR.exists():
        return []
    overview = []
    for team_dir in TEAMS_DIR.iterdir():
        if not team_dir.is_dir():
            continue
        name = team_dir.name
        config = load_json(team_dir / "config.json") or {}
        agent_count = len(config.get("members", []))
        task_dir = TASKS_DIR / name
        task_count = 0
        active = False
        if task_dir.exists():
            for f in task_dir.glob("*.json"):
                task_count += 1
                if not active:
                    data = load_json(f)
                    if data and data.get("status") == "in_progress":
                        active = True
        overview.append({
            "name": name,
            "agent_count": agent_count,
            "task_count": task_count,
            "active": active,
        })
    return overview


def _find_claude_sessions() -> list:
    """Find running Claude Code processes and correlate with teams."""
    sessions = []
    try:
        result = _sp.run(
            ["ps", "aux"],
            capture_output=True, text=True, timeout=5
        )
        for line in result.stdout.splitlines():
            if "claude" not in line.lower():
                continue
            if "grep" in line or "app.py" in line:
                continue
            parts = line.split(None, 10)
            if len(parts) < 2:
                continue
            pid = parts[1]
            sessions.append({
                "pid": int(pid),
                "command": parts[10] if len(parts) > 10 else "",
            })
    except Exception:
        pass

    team_pids = {}
    if TEAMS_DIR.exists():
        for team_dir in TEAMS_DIR.iterdir():
            if not team_dir.is_dir():
                continue
            config = load_json(team_dir / "config.json") or {}
            team_pids[team_dir.name] = config.get("members", [])

    return sessions


# --- Routes ---

@app.route("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.route("/api/teams")
def api_teams():
    return jsonify({"teams": load_all_teams()})


@app.route("/api/stream")
def api_stream():
    def generate():
        global _last_push
        while True:
            try:
                item = _event_queue.get(timeout=30)
                now = time.time()
                if now - _last_push >= _DEBOUNCE_S:
                    _last_push = now
                    if isinstance(item, tuple):
                        _, event_type = item
                    else:
                        event_type = "update"
                    yield f"event: {event_type}\ndata: {{}}\n\n"
            except Empty:
                yield ": keepalive\n\n"

    return Response(generate(), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.route("/api/overview")
def api_overview():
    return jsonify({"teams": load_overview()})


@app.route("/api/health")
def api_health():
    team_count = len(list(TEAMS_DIR.iterdir())) if TEAMS_DIR.exists() else 0
    return jsonify({
        "status": "ok",
        "uptime_s": int(time.time() - _server_start),
        "team_count": team_count,
    })


@app.route("/api/sessions")
def api_sessions():
    return jsonify({"sessions": _find_claude_sessions()})


# --- Main ---

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5111, debug=False, threaded=True)
