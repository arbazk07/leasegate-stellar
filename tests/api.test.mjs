import assert from "node:assert/strict";
import test from "node:test";
import { extractContractErrorCode, formatSorobanError, stroopsToXlm, xlmToStroops } from "../lib/stellar_client.mjs";

test("xlmToStroops and stroopsToXlm roundtrip", () => {
  assert.equal(xlmToStroops(10), 100_000_000n);
  assert.equal(xlmToStroops("4.5"), 45_000_000n);
  assert.equal(stroopsToXlm(45_000_000n), "4.5");
  assert.equal(stroopsToXlm(100_000_000n), "10");
});

test("Soroban contract error parser decodes ExceedsPerTxCap (#7)", () => {
  const raw = "HostError: Error(Contract, #7) executing contract";
  assert.equal(extractContractErrorCode(raw), 7);
  assert.match(formatSorobanError(raw), /ExceedsPerTxCap/);
});
