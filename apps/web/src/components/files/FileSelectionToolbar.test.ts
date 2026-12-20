import { describe, expect, it } from "vite-plus/test";
import { resolveEditorSelectedLineRange } from "./FileSelectionToolbar";

describe("resolveEditorSelectedLineRange", () => {
  it("converts single, multi-line, trailing-column-0, backward, and multi selections", () => {
    expect(resolveEditorSelectedLineRange(undefined, 10)).toBeNull();
    expect(
      resolveEditorSelectedLineRange(
        [{ start: { line: 2, character: 4 }, end: { line: 2, character: 4 } }],
        10,
      ),
    ).toBeNull();
    expect(
      resolveEditorSelectedLineRange(
        [{ start: { line: 0, character: 2 }, end: { line: 0, character: 9 } }],
        10,
      ),
    ).toEqual({ startLine: 1, endLine: 1 });
    expect(
      resolveEditorSelectedLineRange(
        [{ start: { line: 1, character: 0 }, end: { line: 4, character: 0 } }],
        10,
      ),
    ).toEqual({ startLine: 2, endLine: 4 });
    expect(
      resolveEditorSelectedLineRange(
        [{ start: { line: 5, character: 3 }, end: { line: 2, character: 1 } }],
        10,
      ),
    ).toEqual({ startLine: 3, endLine: 6 });
    expect(
      resolveEditorSelectedLineRange(
        [
          { start: { line: 1, character: 0 }, end: { line: 2, character: 5 } },
          { start: { line: 6, character: 1 }, end: { line: 7, character: 0 } },
        ],
        10,
      ),
    ).toEqual({ startLine: 2, endLine: 7 });
  });
});
