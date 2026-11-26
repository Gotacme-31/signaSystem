import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(process.cwd(), "../..");
const controller = readFileSync(
  resolve(root, "apps/api/src/controllers/branch-shipping-origin.controller.ts"),
  "utf8"
);

const getStart = controller.indexOf("export async function getBranchShippingOrigin");
const getEnd = controller.indexOf("export async function upsertBranchShippingOrigin", getStart);
const getFn = controller.slice(getStart, getEnd);
const upsertFn = controller.slice(getEnd);

test("getBranchShippingOrigin 404s on an unknown branch instead of returning null silently", () => {
  assert.match(getFn, /prisma\.branch\.findUnique/);
  assert.match(getFn, /Sucursal no encontrada/);
  assert.match(getFn, /prisma\.branchShippingOrigin\.findUnique\(\{\s*where: \{ branchId \}/);
});

test("upsertBranchShippingOrigin validates input with the shared validator before writing, and creates or updates via a single upsert call", () => {
  assert.match(upsertFn, /validateBranchShippingOriginInput\(req\.body\)/);
  assert.match(upsertFn, /validationError instanceof ShippingAddressError/);
  assert.match(upsertFn, /prisma\.branchShippingOrigin\.upsert\(\{\s*where: \{ branchId \},\s*create: \{ branchId, \.\.\.data \},\s*update: \{ \.\.\.data \},/);
});

test("neither handler reimplements auth: they rely entirely on the router-level auth+requireAdmin gate", () => {
  assert.doesNotMatch(controller, /req\.auth/);
  assert.doesNotMatch(controller, /role\s*===\s*"ADMIN"/);
});
