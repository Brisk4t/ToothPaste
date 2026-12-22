import { describe, it, expect } from "vitest";
import { pauseKeyFromCode, pauseKeyLabel } from "./keyBindings";

describe("pauseKeyFromCode", () => {
    it("treats both sides of a modifier as one key", () => {
        expect(pauseKeyFromCode("ControlLeft")).toBe("Control");
        expect(pauseKeyFromCode("ControlRight")).toBe("Control");
        expect(pauseKeyLabel("Meta")).toBe("Win / Cmd");
    });

    it("allows function keys and nothing else", () => {
        expect(pauseKeyFromCode("F8")).toBe("F8");
        for (const code of ["KeyA", "Digit1", "Space", "Enter", "ArrowLeft", "F25"]) expect(pauseKeyFromCode(code)).toBeNull();
    });
});
