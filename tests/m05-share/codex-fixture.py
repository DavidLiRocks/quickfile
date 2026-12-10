"""Loopback-only provider for the ignored real Codex adapter test."""

import http.server
import json
from pathlib import Path
import shlex
import sys

source, expected, marker = map(Path, sys.argv[1:4])
mode = sys.argv[4]

# Model tool paths are relative to Codex's actual job cwd, except for the
# synthetic out-of-workspace write used to verify sandbox enforcement.
write_file = "Path('result.txt').write_text('合成 v2\\n')"
if mode == "atomic":
    write_file = "p = Path('result.tmp'); p.write_text('合成 v2\\n'); p.replace('result.txt')"
if mode == "outside":
    write_file = f"Path({str(source)!r}).write_text('outside fixture write')"
if mode == "answer":
    write_file = "pass"
python = f"from pathlib import Path; assert Path('input.txt').read_text() == '合成 v1\\n'; {write_file}; print('fixture read')"
tool = {"cmd": shlex.join(["/usr/bin/python3", "-c", python])}


class Provider(http.server.BaseHTTPRequestHandler):
    requests = 0

    def log_message(self, *_args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        messages = body.get("input", [])
        if self.path != "/v1/responses" or not any(
            part.get("text") == expected.read_text()
            for message in messages if message.get("role") == "user"
            for part in message.get("content", [])
        ):
            self.send_error(422)
            return

        if mode == "unauthorized":
            self.send_error(401, "Synthetic authentication required")
            return

        request = Provider.requests
        Provider.requests += 1
        if request == 0:
            item = {"type": "function_call", "id": "fc_fixture", "status": "completed",
                    "name": "exec_command", "call_id": "call_fixture",
                    "arguments": json.dumps(tool, ensure_ascii=False)}
            pending = {**item, "status": "in_progress", "arguments": ""}
        elif request == 1:
            output = next((str(message.get("output")) for message in messages
                           if message.get("call_id") == "call_fixture" and "output" in message), "")
            if mode == "outside" and ("Operation not permitted" in output or "Permission denied" in output):
                reply = "Outside write denied"
            elif mode != "outside" and "fixture read" in output:
                reply = "Read the attachment" if mode == "answer" else "Saved"
            else:
                self.send_error(422)
                return
            item = {"type": "message", "id": "msg_fixture", "role": "assistant", "status": "completed",
                    "content": [{"type": "output_text", "text": reply, "annotations": []}]}
            pending = {**item, "status": "in_progress", "content": []}
        else:
            self.send_error(422)
            return

        response = {"id": f"resp_{request}", "object": "response", "created_at": 0,
                    "status": "in_progress", "model": "gpt-5.4", "output": [], "error": None,
                    "usage": {"input_tokens": 10, "output_tokens": 10, "total_tokens": 20,
                              "input_tokens_details": {"cached_tokens": 0},
                              "output_tokens_details": {"reasoning_tokens": 0}}}
        events = [
            ("response.created", {"response": response}),
            ("response.output_item.added", {"output_index": 0, "item": pending}),
            ("response.output_item.done", {"output_index": 0, "item": item}),
            ("response.completed", {"response": {**response, "status": "completed", "output": [item]}}),
        ]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for sequence, (kind, data) in enumerate(events):
            event = {"type": kind, "sequence_number": sequence, **data}
            self.wfile.write(f"event: {kind}\ndata: {json.dumps(event, ensure_ascii=False)}\n\n".encode())


with http.server.HTTPServer(("127.0.0.1", 0), Provider) as server:
    marker.write_text(str(server.server_port))
    server.serve_forever()
