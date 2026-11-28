import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ManualChangeTracker } from "../manual-change-tracker.ts";

describe("ManualChangeTracker", () => {
  it("keeps changes suppressed until every overlapping agent command finishes", () => {
    let now = 0;
    const tracker = new ManualChangeTracker(() => now, 1500);

    tracker.begin();
    tracker.begin();
    tracker.end();
    now = 2000;
    assert.equal(tracker.shouldRecord(), false);

    tracker.end();
    assert.equal(tracker.shouldRecord(), false);
    now = 3500;
    assert.equal(tracker.shouldRecord(), true);
  });

  it("does not start a new suppression window for an overlapping command", () => {
    let now = 0;
    const tracker = new ManualChangeTracker(() => now, 1500);

    tracker.begin();
    tracker.begin();
    tracker.end();
    now = 1000;
    tracker.end();
    now = 2500;
    assert.equal(tracker.shouldRecord(), true);
  });
});
