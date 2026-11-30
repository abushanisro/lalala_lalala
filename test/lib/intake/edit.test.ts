import { describe, expect, it } from "vitest";

import type { Entry } from "@/lib/intake/conversation";
import { before, dropsBuild, leavesBehind, sentVia, whyNotEditable, type UserEntry } from "@/lib/intake/edit";

const picture = new File(["x"], "flange.png", { type: "image/png" });
const prompt: UserEntry = { kind: "user", id: 1, text: "cost this, it is machined", files: [picture], via: "build" };
const step: Entry = { kind: "step", id: 2, key: "read:1:flange.png", title: "Reviewed flange.png", state: "done", detail: "" };
const said: Entry = { kind: "say", id: 3, text: "This is a picture of a part." };
const question: Entry = { kind: "question", id: 4, answer: null, question: { need: { kind: "size", part: "flange.png" }, text: "What is the overall size of flange.png?", hint: "", options: [], pick: null, choices: [], skip: "" } };
const result: Entry = { kind: "result", id: 5, result: { projectId: "P", bomId: "B", cadImported: 0, parts: [{ file: "flange.png", itemId: "I1", costed: true, detail: "" }] } };
const toAgent: UserEntry = { kind: "user", id: 6, text: "make it 50,000 a year", files: [], agent: true };
const change: Entry = { kind: "change", id: 7, itemId: "I1", checkpointId: "C1", summary: "50,000 a year", rows: [], warnings: [],
  before: { total: 2, material: 1, process: 1, setup: 0, tooling: 0 }, after: { total: 1.5, material: 1, process: 0.5, setup: 0, tooling: 0 } };
const asked: UserEntry = { kind: "user", id: 9, text: "what steel is used for shafts?", files: [], via: "ask" };
const answer: Entry = { kind: "say", id: 10, text: "Often a medium carbon steel." };
const making: Entry = { kind: "step", id: 11, key: "make:12:project", title: "Could not create the BOM", state: "failed", detail: "" };

describe("editing a sent message", () => {
  it("is offered for the prompt while only questions were asked", () => {
    expect(whyNotEditable([prompt, step, said, question], 1, false)).toBeNull();
    expect(whyNotEditable([prompt], 1, false)).toBeNull();
    expect(leavesBehind([prompt, step, said, question], 1)).toBe(false);
  });

  it("is not offered while the conversation is busy, or for anything that is not the person's own message", () => {
    expect(whyNotEditable([prompt, step], 1, true)).toBe("Wait until this is finished, or stop it.");
    expect(whyNotEditable([prompt, step, said], 3, false)).toBe("Only a message you sent can be edited.");
    expect(whyNotEditable([prompt], 99, false)).toBe("Only a message you sent can be edited.");
  });

  it("is offered for the prompt once its parts were made: the project made from it is left as it is, and the page is told so", () => {
    expect(whyNotEditable([prompt, step, said, question, result], 1, false)).toBeNull();
    expect(leavesBehind([prompt, step, said, question, result], 1)).toBe(true);
    // The made part's cost was changed in the chat beside it: the change stays with the part that is left behind.
    expect(whyNotEditable([prompt, result, toAgent, change], 1, false)).toBeNull();
    // The creation failed part of the way: what was made is in Projects, and no result came back.
    const stopped = [prompt, step, said, making, { kind: "say", id: 13, text: "Stopped: the server did not answer." } satisfies Entry];
    expect(whyNotEditable(stopped, 1, false)).toBeNull();
    expect(leavesBehind(stopped, 1)).toBe(true);
    expect(leavesBehind([prompt, result, toAgent], 6)).toBe(false);          // the part was made before this message: it stays beside the chat
    expect(leavesBehind([prompt], 99)).toBe(false);
  });

  it("counts a part made first, for its 3D model, as made: editing the prompt leaves its project behind, and a question asked meanwhile cannot be edited", () => {
    const model: Entry = { kind: "model", id: 14, itemId: "I1", projectId: "P", bomId: "B", file: "flange.png", name: "FLANGE", state: "ready" };
    // The model waits for the person's word: no result yet, but the project and the part are on the server.
    expect(whyNotEditable([prompt, step, said, model], 1, false)).toBeNull();
    expect(leavesBehind([prompt, step, said, model], 1)).toBe(true);
    // A change made to that part in the chat goes with it when the prompt is edited: it does not block the edit.
    expect(whyNotEditable([prompt, model, toAgent, change], 1, false)).toBeNull();
    // A question asked before the model came is no longer the last word once the build went on to make it.
    expect(whyNotEditable([prompt, asked, answer, model], 9, false)).toBe("The build went on after this message, so it cannot be edited. Ask it as a new message.");
  });

  it("is offered for a message to the chat beside a part until that message changed the cost, and again once the change is undone", () => {
    const answered: Entry = { kind: "agent", id: 8, text: "It costs $2.00 per part." };
    expect(whyNotEditable([prompt, result, toAgent, answered], 6, false)).toBeNull();
    expect(whyNotEditable([prompt, result, toAgent, change], 6, false)).toBe("A change was made after this message. Undo that change first.");
    expect(whyNotEditable([prompt, result, toAgent, { ...change, undone: true }], 6, false)).toBeNull();
    // A second build was begun after the message and its part was changed: that part and its change are left behind with the cut.
    const second: UserEntry = { ...prompt, id: 20 };
    const made: Entry = { kind: "result", id: 21, result: { projectId: "P2", bomId: "B2", cadImported: 0, parts: [{ file: "flange.png", itemId: "I2", costed: true, detail: "" }] } };
    expect(whyNotEditable([prompt, result, toAgent, answered, second, made, { ...toAgent, id: 22 }, { ...change, id: 23, itemId: "I2" }], 6, false)).toBeNull();
    // But a change to the first part, which stays beside the chat, is undone first.
    expect(whyNotEditable([prompt, result, toAgent, answered, second, made, { ...toAgent, id: 22 }, { ...change, id: 23 }], 6, false))
      .toBe("A change was made after this message. Undo that change first.");
  });

  it("is offered for a question that was only asked, but not once the build it interrupted went on after it", () => {
    expect(whyNotEditable([asked, answer], 9, false)).toBeNull();
    // Asked while the build waited on a question: nothing of the build came after it, so it is asked again and the build still waits.
    expect(whyNotEditable([prompt, step, said, question, asked, answer], 9, false)).toBeNull();
    // The build's first question was answered and it asked its next one after the Ask: cutting back would take that question away.
    const went = "The build went on after this message, so it cannot be edited. Ask it as a new message.";
    const taken: Entry = { ...question, answer: { action: "accept", value: "120 x 80 x 40" } };
    expect(whyNotEditable([prompt, step, said, taken, asked, answer, { ...question, id: 12 }], 9, false)).toBe(went);
    // It made its parts after the Ask: cutting back would take them from the chat while the build's own message stays.
    expect(whyNotEditable([prompt, step, said, taken, asked, answer, result], 9, false)).toBe(went);
    expect(whyNotEditable([prompt, step, said, taken, asked, answer, making], 9, false)).toBe(went);
    // A build that was started after the question goes with it: its questions and its parts are its own.
    const later: UserEntry = { ...prompt, id: 20 };
    expect(whyNotEditable([asked, answer, later, { ...question, id: 21 }], 9, false)).toBeNull();
    expect(whyNotEditable([asked, answer, later, result], 9, false)).toBeNull();
  });

  it("takes a message kept from before the way it was sent was recorded only where it is the first message of the conversation", () => {
    const old: UserEntry = { kind: "user", id: 1, text: "cost this", files: [picture] };
    expect(whyNotEditable([old, step, said, question], 1, false)).toBeNull();
    // Whatever came after it goes with it: the parts made from it, the chat beside them.
    expect(whyNotEditable([old, step, said, result, toAgent, { kind: "agent", id: 8, text: "It costs $2.00 per part." }], 1, false)).toBeNull();
    // One that is not the first could have been a question in the middle of a build: there is no telling.
    expect(whyNotEditable([prompt, step, said, question, { ...old, id: 30 }, answer], 30, false))
      .toBe("This message is from an earlier version of the chat and cannot be edited. Send it as a new message.");
    // It goes the way the box is set now; a recorded message goes the way it was sent, whatever the box says.
    expect(sentVia(old, "plan")).toBe("plan");
    expect(sentVia(prompt, "ask")).toBe("build");
    expect(sentVia(asked, "build")).toBe("ask");
    expect(sentVia(toAgent, "build")).toBe("agent");
  });

  it("is not offered for a question while a plan waits to be checked, but is for the message the plan came from", () => {
    const planned: UserEntry = { ...prompt, via: "plan" };
    const waits = "A plan is waiting to be checked. Create the project from it first, or start over.";
    expect(whyNotEditable([planned, step, said, asked, answer], 9, false, true)).toBe(waits);
    expect(whyNotEditable([planned, step, said, asked, answer], 1, false, true)).toBeNull();
    expect(whyNotEditable([asked, answer, { ...planned, id: 20 }], 9, false, true)).toBeNull();     // the plan's message goes with the cut
    expect(whyNotEditable([planned, step, said, asked, answer], 9, false, false)).toBeNull();
  });

  it("cuts the conversation back to just before the message", () => {
    const thread = [prompt, step, said, question];
    expect(before(thread, 1)).toEqual([]);
    expect(before([prompt, result, toAgent, change], 6)).toEqual([prompt, result]);
    expect(before(thread, 99)).toEqual(thread);
    expect(thread).toHaveLength(4);                 // the conversation itself is not touched
  });

  it("knows when the cut takes a build's own message away, so that build is begun again or dropped", () => {
    expect(dropsBuild([prompt, step, said, question], 1)).toBe(true);
    expect(dropsBuild([prompt, step, said, question, asked, answer], 9)).toBe(false);       // the build still waits on its question
    expect(dropsBuild([asked, answer, { ...prompt, id: 20 }, { ...question, id: 21 }], 9)).toBe(true);
    expect(dropsBuild([prompt, result, toAgent], 6)).toBe(false);
    expect(dropsBuild([prompt], 99)).toBe(false);
  });
});
