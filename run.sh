#!/bin/bash
cd ~/Projekte/AgentSwarmDashboard
if [ ! -d "venv" ]; then
    python3 -m venv venv
    source venv/bin/activate
    pip install -r requirements.txt
else
    source venv/bin/activate
fi
python3 app.py &
APP_PID=$!
sleep 1
echo "Dashboard running on http://localhost:5111 (PID: $APP_PID)"
echo "Press Ctrl+C to stop"
trap "kill $APP_PID 2>/dev/null" EXIT
wait $APP_PID
