import { createConnection } from "node:net";

const maxDraftBytes = 256 * 1024;

export default function (pi) {
  pi.registerFlag("quickfile-draft", {
    type: "string",
    description: "Load an unsent QuickFile draft",
  });

  pi.registerFlag("quickfile-draft-cwd", {
    type: "string",
    description: "Expected working directory for the QuickFile draft",
  });

  pi.on("session_start", (event, ctx) => {
    const path = pi.getFlag("quickfile-draft");
    const cwd = pi.getFlag("quickfile-draft-cwd");
    if (event.reason !== "startup" || !ctx.hasUI || typeof path !== "string") return;
    if (typeof cwd !== "string" || cwd !== ctx.cwd) return;

    const socket = createConnection({ path, allowHalfOpen: true });
    const parts = [];
    let total = 0;
    socket.setTimeout(10_000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("data", (part) => {
      total += part.length;
      if (total > maxDraftBytes + 4) {
        socket.destroy();
        return;
      }
      parts.push(part);
    });
    socket.on("end", () => {
      const frame = Buffer.concat(parts, total);
      if (cwd !== ctx.cwd || frame.length < 4 || frame.readUInt32BE(0) !== frame.length - 4) {
        socket.destroy();
        return;
      }
      const text = frame.subarray(4).toString("utf8");
      ctx.ui.setEditorText(text);
      socket.end(Buffer.of(ctx.ui.getEditorText() === text ? 1 : 0));
    });
  });
}
