// Writes down what a new Claude session did with the connector, call by call:
//
//   claude -p "<question>" --mcp-config .mcp.json --strict-mcp-config \
//     --setting-sources project --allowedTools mcp__cliquet --tools "" \
//     --no-session-persistence --output-format stream-json --verbose > session.jsonl
//   node scripts/session.mjs session.jsonl "<question>" > docs/sessions/some-name.md
//
// Nothing is reworded. What other tools than ours read is left out, and paths
// of the computer are cut.
import { readFileSync } from "node:fs";

const [file, question] = process.argv.slice(2);
const messages = readFileSync(file, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const start = messages.find(({ subtype }) => subtype === "init");
const end = messages.findLast(({ type }) => type === "result");
const clean = (text) => text.replaceAll(`${start.cwd}/`, "").replaceAll(start.cwd, ".").trimEnd();
const fold = (title, text) => [
  "<details>",
  `<summary>${title}</summary>`,
  "",
  "````text",
  clean(text),
  "````",
  "",
  "</details>",
  "",
];

const guardian = start.tools.includes("mcp__cliquet__place_guard");
const alone = start.tools.every((name) => name.startsWith("mcp__cliquet__"));
const lines = [
  `# ${start.model}, ${Math.round(end.duration_ms / 1000)} seconds`,
  "",
  `Guardian mode ${guardian ? "on" : "off"}. ${alone ? "It had the tools of the connector and nothing else." : "It started in a fresh clone of this repository, with all the tools of Claude Code."}`,
  "",
  ...question.split("\n").map((line) => `> ${line}`),
  "",
];
/** The calls of our own connector, by their id. */
const ours = new Set();
for (const { type, message } of messages) {
  if (type !== "assistant" && type !== "user") continue;
  for (const part of [message.content].flat()) {
    if (part.type === "text" && type === "assistant") lines.push(clean(part.text), "");
    if (part.type === "tool_use") {
      const [, name] = /^mcp__cliquet__(\w+)$/.exec(part.name) ?? [];
      if (name) ours.add(part.id);
      const given = clean(JSON.stringify(part.input, null, 1).replace(/\n\s*/g, " "));
      lines.push(`**${name ?? part.name}**`, "", "````json", given, "````", "");
    }
    if (part.type === "tool_result" && ours.has(part.tool_use_id)) {
      const text = [part.content].flat().map((piece) => piece.text ?? piece);
      lines.push(...fold(part.is_error ? "It says no" : "What it says", text.join("\n")));
    }
  }
}
console.log(lines.join("\n").trimEnd());
