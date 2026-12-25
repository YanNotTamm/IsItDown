import { describe, expect, it } from "vitest";
import { TARGETS, type TargetConfig, validateTargets } from "../src/config";

function makeTarget(overrides: Partial<TargetConfig> = {}): TargetConfig {
  return {
    id: "vps-1",
    name: "VPS 1",
    url: "https://vps1.example.com/health",
    enabled: true,
    ...overrides,
  };
}

describe("validateTargets", () => {
  it("accepts the default TARGETS config", () => {
    expect(() => validateTargets(TARGETS)).not.toThrow();
  });

  it("rejects empty target list", () => {
    expect(() => validateTargets([])).toThrow();
  });

  it("rejects more than 10 targets", () => {
    const tooMany = Array.from({ length: 11 }, (_, i) =>
      makeTarget({ id: `t-${i}`, name: `Target ${i}` }),
    );
    expect(() => validateTargets(tooMany)).toThrow();
  });

  it("accepts 10 targets", () => {
    const ten = Array.from({ length: 10 }, (_, i) =>
      makeTarget({ id: `t-${i}`, name: `Target ${i}` }),
    );
    expect(() => validateTargets(ten)).not.toThrow();
  });

  it("rejects duplicate target ids", () => {
    expect(() =>
      validateTargets([
        makeTarget({ id: "dup" }),
        makeTarget({ id: "dup", name: "Duplicate" }),
      ]),
    ).toThrow(/Duplicate/);
  });

  it("rejects empty target id", () => {
    expect(() => validateTargets([makeTarget({ id: "   " })])).toThrow();
  });

  it("rejects IPv4 literal URL", () => {
    expect(() =>
      validateTargets([makeTarget({ url: "http://1.2.3.4/health" })]),
    ).toThrow(/hostname/i);
  });

  it("rejects IPv6 literal URL", () => {
    expect(() =>
      validateTargets([makeTarget({ url: "http://[::1]/health" })]),
    ).toThrow(/hostname/i);
  });

  it("rejects non-http/https URL protocols", () => {
    expect(() =>
      validateTargets([makeTarget({ url: "ftp://example.com/health" })]),
    ).toThrow(/protocol/i);
  });

  it("rejects invalid expectedStatus values", () => {
    expect(() => validateTargets([makeTarget({ expectedStatus: 99 })])).toThrow();
    expect(() => validateTargets([makeTarget({ expectedStatus: 600 })])).toThrow();
    expect(() =>
      validateTargets([makeTarget({ expectedStatus: 200.5 })]),
    ).toThrow();
  });

  it("accepts valid expectedStatus values", () => {
    expect(() =>
      validateTargets([makeTarget({ expectedStatus: 200 })]),
    ).not.toThrow();
    expect(() =>
      validateTargets([makeTarget({ expectedStatus: 204 })]),
    ).not.toThrow();
  });
});
