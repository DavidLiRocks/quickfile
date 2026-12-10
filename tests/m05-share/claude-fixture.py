"""Loopback provider for the ignored real Claude Code adapter test."""

import http.server
import json
from pathlib import Path
import sys

source, expected, marker = map(Path, sys.argv[1:4])
expect_edit = sys.argv[4] == "write"

ORIGINAL = "合成 v1"
UPDATED = "合成 v2"


class Provider(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        messages = body.get("messages", [])
        if not self.path.startswith("/v1/messages") or not any(
            part.get("text") == expected.read_text()
            for message in messages if message.get("role") == "user"
            for part in message.get("content", [])
        ):
            self.send_error(422)
            return

        results = {
            part["tool_use_id"]: part
            for message in messages if message.get("role") == "user"
            for part in message.get("content", []) if part.get("type") == "tool_result"
        }
        if "fixture_read" not in results:
            name, args, call = "Read", {"file_path": str(source)}, "fixture_read"
        elif "fixture_edit" not in results and ORIGINAL in str(results["fixture_read"]):
            name, args, call = (
                "Edit",
                {"file_path": str(source), "old_string": ORIGINAL, "new_string": UPDATED},
                "fixture_edit",
            )
        elif "fixture_edit" in results and bool(results["fixture_edit"].get("is_error")) != expect_edit:
            name, call = None, "fixture_finished"
        else:
            self.send_error(422)
            return

        if name:
            block = {"type": "tool_use", "id": call, "name": name, "input": {}}
            delta = {"type": "input_json_delta", "partial_json": json.dumps(args, ensure_ascii=False)}
            reason = "tool_use"
        else:
            block = {"type": "text", "text": ""}
            delta = {"type": "text_delta", "text": "Edited" if expect_edit else "Edit denied"}
            reason = "end_turn"
        message = {
            "id": f"msg_{call}", "type": "message", "role": "assistant", "model": body["model"],
            "content": [], "stop_reason": None, "stop_sequence": None,
            "usage": {"input_tokens": 10, "output_tokens": 1},
        }
        events = [
            ("message_start", {"message": message}),
            ("content_block_start", {"index": 0, "content_block": block}),
            ("content_block_delta", {"index": 0, "delta": delta}),
            ("content_block_stop", {"index": 0}),
            ("message_delta", {"delta": {"stop_reason": reason}, "usage": {"output_tokens": 10}}),
            ("message_stop", {}),
        ]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for kind, fields in events:
            event = json.dumps({"type": kind, **fields}, ensure_ascii=False)
            self.wfile.write(f"event: {kind}\ndata: {event}\n\n".encode())


with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server:
    marker.write_text(str(server.server_port))
    server.serve_forever()
