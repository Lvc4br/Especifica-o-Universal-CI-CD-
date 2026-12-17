const test = require("node:test");
const assert = require("node:assert/strict");
const application = import("../dist/index.js");

test("registers only the intended passive webhook listeners", async () => {
  const { default: registerApplication } = await application;
  const registeredEvents = [];
  const app = {
    on(eventName, handler) {
      registeredEvents.push({ eventName, handler });
    }
  };

  registerApplication(app);

  assert.deepEqual(
    registeredEvents.map(({ eventName }) => eventName),
    [
      "pull_request.opened",
      "pull_request.synchronize",
      "installation.created"
    ]
  );
  assert.ok(registeredEvents.every(({ handler }) => typeof handler === "function"));
});
