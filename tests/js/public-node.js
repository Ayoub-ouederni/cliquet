// The practice network behind HTTP, as a public node and its faucet.
import { createServer } from "node:http";

/**
 * @param {import("../../client/practice.js").PracticeNetwork} practice
 * @param {(request: any, response: any, answer: any) => boolean} [spoil] may change
 *   an answer, or give another one and return true
 */
export function publicNode(practice, spoil = () => false) {
  return createServer(async (request, response) => {
    const address = new URL(request.url, "http://localhost").searchParams.get("addr");
    let answer = {};
    let status = 200;
    if (address) {
      await practice.fund(address).catch(() => (status = 400));
    } else {
      const parts = await Array.fromAsync(request);
      answer = practice.answer(JSON.parse(Buffer.concat(parts).toString()));
    }
    if (spoil(request, response, answer)) return;
    response.writeHead(status).end(JSON.stringify(answer));
  });
}
