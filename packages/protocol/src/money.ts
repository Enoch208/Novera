import { formatUnits, parseUnits } from "viem";
import { z } from "zod";

export const minorUnitsString = z
  .string()
  .regex(/^\d+$/, "Expected base units as a decimal string");

export const toMinorString = (amount: bigint): string => {
  if (amount < 0n) throw new RangeError("Amounts must be non-negative");
  return amount.toString();
};

export const fromMinorString = (value: string): bigint => BigInt(minorUnitsString.parse(value));

const groupThousands = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

const validateDecimals = (decimals: number): void => {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new RangeError("Token decimals must be an integer from 0 to 255.");
  }
};

export const formatTokenAmount = (
  amountMinor: bigint,
  decimals: number,
  minFraction = 2,
): string => {
  validateDecimals(decimals);
  const negative = amountMinor < 0n;
  const [whole = "0", fraction = ""] = formatUnits(
    negative ? -amountMinor : amountMinor,
    decimals,
  ).split(".");
  const paddedFraction = fraction.padEnd(Math.min(minFraction, decimals), "0");
  const body = paddedFraction
    ? `${groupThousands(whole)}.${paddedFraction}`
    : groupThousands(whole);
  return negative ? `-${body}` : body;
};

// Validate grouping before removing commas so a typo cannot change the amount.
const decimalInput = /^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/;

export const parseTokenAmount = (input: string, decimals: number): bigint => {
  validateDecimals(decimals);
  const trimmed = input.trim();
  if (!decimalInput.test(trimmed)) throw new RangeError("Invalid token amount.");
  const fraction = trimmed.split(".")[1] ?? "";
  if (fraction.length > decimals) {
    throw new RangeError(`At most ${String(decimals)} decimal places are allowed`);
  }
  return parseUnits(trimmed.replaceAll(",", ""), decimals);
};
