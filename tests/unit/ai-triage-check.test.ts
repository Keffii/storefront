import { describe, expect, it } from "vitest";

// Throwaway test that fails on purpose to exercise the AI CI triage workflow.
// This PR is closed without merging.
describe("ai triage check", () => {
  it("adds two numbers", () => {
    const sum = 2 + 2;
    expect(sum).toBe(5);
  });
});
