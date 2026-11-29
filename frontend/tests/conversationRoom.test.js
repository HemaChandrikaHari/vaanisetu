import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createElement, StrictMode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";

test("an idle translated-capable room renders without starting a connection or displaying an error", async (t) => {
  const source = new URL("../src/ConversationRoom.jsx", import.meta.url);
  const { code } = await transformWithOxc(await readFile(source, "utf8"), source.pathname, {
    jsx: { runtime: "automatic" },
  });
  const moduleCode = code.replace(/from "([^"]+)"/g, (_, specifier) => {
    const url = specifier.startsWith(".") ? new URL(specifier, source).href : import.meta.resolve(specifier);
    return `from "${url}"`;
  });
  const { default: ConversationRoom } = await import("data:text/javascript," + encodeURIComponent(moduleCode));
  t.mock.method(globalThis, "fetch", assert.fail);
  const markup = renderToStaticMarkup(createElement(StrictMode, null, createElement(ConversationRoom, {
    apiBase: "https://room.example", authHeaders: assert.fail, liveReady: true,
  })));
  assert.match(markup, /Create a room/);
  assert.match(markup, /Join room/);
  assert.match(markup, /class="room-live" hidden=""/);
  assert.doesNotMatch(markup, /role="alert"|role="status"/);
});
