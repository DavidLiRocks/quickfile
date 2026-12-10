"""Loopback provider for the optional real Pi RPC test."""

import http.server
import json
from pathlib import Path
import sys

source, expected, marker = map(Path, sys.argv[1:4])
mode = sys.argv[4]


class Provider(http.server.BaseHTTPRequestHandler):
    requests = 0

    def log_message(self, *_args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        messages = body.get("messages", [])
        if self.path != "/v1/chat/completions" or not any(
            message.get("role") == "user"
            and (
                message.get("content") == expected.read_text()
                or any(
                    part.get("text") == expected.read_text()
                    for part in message.get("content", [])
                    if isinstance(part, dict)
                )
            )
            for message in messages
        ):
            self.send_error(422)
            return
        if mode == "draft":
            expected.with_name("provider-requested").touch()
        if mode == "unauthorized":
            self.send_error(401, "Synthetic authentication denied")
            return

        index = Provider.requests
        Provider.requests += 1
        result = [message for message in messages if message.get("role") == "tool"]
        if index == 0:
            tool, args = "read", {"path": "input.txt"}
        elif index == 1 and result and "合成 v1" in str(result[-1]):
            tool, args = "write", {"path": "result.txt", "content": "合成 v2\n"}
        elif index == 2 and len(result) == 2 and "Successfully wrote" in str(result[-1]):
            tool = None
        else:
            self.send_error(422)
            return
        if tool:
            function = {"name": tool, "arguments": json.dumps(args, ensure_ascii=False)}
            delta = {"role": "assistant", "tool_calls": [{
                "index": 0, "id": f"call_{index}", "type": "function", "function": function
            }]}
            finish = "tool_calls"
        else:
            delta = {"role": "assistant", "content": "Saved"}
            finish = "stop"
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        base = {"id": f"chatcmpl_{index}", "object": "chat.completion.chunk",
                "created": 1, "model": "probe"}
        for chunk, reason in [(delta, None), ({}, finish)]:
            event = {**base, "choices": [{"index": 0, "delta": chunk, "finish_reason": reason}]}
            self.wfile.write(f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server:
    marker.write_text(str(server.server_port))
    server.serve_forever()
