import { readFileSync, renameSync, writeFileSync } from "node:fs";

export default function (pi) {
  pi.registerFlag("quickfile-draft-probe", {
    type: "string",
    description: "Prefill a synthetic QuickFile draft",
  });
  pi.on("session_start", (event, ctx) => {
    const request = pi.getFlag("quickfile-draft-probe");
    if (event.reason !== "startup" || !ctx.hasUI || typeof request !== "string") return;

    const draft = readFileSync(request, "utf8");
    ctx.ui.setEditorText(draft);
    const receipt = JSON.stringify({ exact: draft === ctx.ui.getEditorText(), cwd: process.cwd() });
    const temporary = request + ".tmp";
    writeFileSync(temporary, receipt, { mode: 0o600, flag: "wx" });
    renameSync(temporary, request + ".ack");
  });
}
