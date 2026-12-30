// @ts-check
/** The connector: reads requests on its input, and writes answers on its output. */
import { createInterface } from "node:readline";
import { Server } from "./server.js";
import { Toolbox } from "./tools.js";

const guardian = process.env.CLIQUET_GUARDIAN === "on";
const server = new Server(new Toolbox({ guardian }), "0.1.0");
// Only answers may go to the output. Whatever a library prints goes elsewhere.
console.log = console.info = console.debug = console.error;
console.error(`Cliquet is listening. The guardian mode is ${guardian ? "on" : "off"}.`);
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  server.answer(line).then((answer) => answer && process.stdout.write(`${answer}\n`));
}
