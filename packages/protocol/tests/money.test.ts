import { describe, expect, it } from "vitest";
import {
  formatTokenAmount,
  fromMinorString,
  parseTokenAmount,
  toMinorString,
} from "@novera/protocol";

describe("formatTokenAmount", () => {
  it("pads to two decimals and groups thousands", () => {
    expect(formatTokenAmount(100_000_000n, 6)).toBe("100.00");
    expect(formatTokenAmount(2_500_000n, 6)).toBe("2.50");
    expect(formatTokenAmount(1_234_567_891n, 6)).toBe("1,234.567891");
  });

  it("formats zero", () => {
    expect(formatTokenAmount(0n, 6)).toBe("0.00");
  });

  it("shows signed balance changes without rounding", () => {
    expect(formatTokenAmount(-1n, 18)).toBe("-0.000000000000000001");
  });

  it.each([0, 6, 18])("round-trips large amounts at %i decimals", (decimals) => {
    const amount = 123_456_789_012_345_678_901_234_567_891n;
    expect(parseTokenAmount(formatTokenAmount(amount, decimals), decimals)).toBe(amount);
  });
});

describe("parseTokenAmount", () => {
  it("parses display amounts into base units without floats", () => {
    expect(parseTokenAmount("100", 6)).toBe(100_000_000n);
    expect(parseTokenAmount("1,234.5", 6)).toBe(1_234_500_000n);
  });

  it("rejects more precision than the token has", () => {
    expect(() => parseTokenAmount("0.0000001", 6)).toThrow(RangeError);
  });

  it("rejects non-numeric input", () => {
    expect(() => parseTokenAmount("1e6", 6)).toThrow(RangeError);
    expect(() => parseTokenAmount("-1", 6)).toThrow(RangeError);
  });

  it.each(["1,2", "12,34,567", "0,001", "1,,000", "0.0,01", "1,"])(
    "rejects misplaced separators in %s",
    (input) => {
      expect(() => parseTokenAmount(input, 6)).toThrow(RangeError);
    },
  );
});

describe("token precision", () => {
  it.each([-1, 1.5, NaN, 256])("rejects invalid decimals %s", (decimals) => {
    expect(() => parseTokenAmount("1", decimals)).toThrow(RangeError);
    expect(() => formatTokenAmount(1n, decimals)).toThrow(RangeError);
  });
});

describe("base-unit strings", () => {
  it("round-trips wire strings to bigint", () => {
    const amount = 100_000_000_000_000_001n;
    expect(fromMinorString(toMinorString(amount))).toBe(amount);
  });

  it("rejects negative or fractional base units", () => {
    expect(() => toMinorString(-1n)).toThrow(RangeError);
    expect(() => fromMinorString("-1")).toThrow();
    expect(() => fromMinorString("1.5")).toThrow();
  });
});
