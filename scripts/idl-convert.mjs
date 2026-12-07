#!/usr/bin/env node
/**
 * Convert a legacy Anchor IDL (what Solana Playground exports for Anchor 0.29) into the Anchor 0.30+/1.x
 * IDL format that the SDK loads with @anchor-lang/core. Discriminators are computed the same way the
 * program computes them: sha256("global:<ix_name>"), sha256("account:<Name>"), sha256("event:<Name>"),
 * first 8 bytes.
 *
 * Usage: node scripts/idl-convert.mjs <legacy-idl.json> <program-id> [out=packages/sdk/src/idl/backr.json]
 * If the input is already in the new format, only the address is updated.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [input, programId, outArg] = process.argv.slice(2);
if (!input || !programId) {
  console.error("Usage: node scripts/idl-convert.mjs <legacy-idl.json> <program-id> [out.json]");
  process.exit(1);
}
if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(programId)) throw new Error(`Not a base58 program id: ${programId}`);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = outArg ?? join(root, "packages/sdk/src/idl/backr.json");

const legacy = JSON.parse(readFileSync(input, "utf8").replace(/^﻿/, ""));
const disc = (s) => [...createHash("sha256").update(s).digest().subarray(0, 8)];
const snake = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z])([A-Z][a-z])/g, "$1_$2").toLowerCase();

function type(t) {
  if (typeof t === "string") return t === "publicKey" ? "pubkey" : t;
  if (t.defined !== undefined) return { defined: { name: typeof t.defined === "string" ? t.defined : t.defined.name } };
  if (t.array) return { array: [type(t.array[0]), t.array[1]] };
  if (t.vec) return { vec: type(t.vec) };
  if (t.option) return { option: type(t.option) };
  if (t.coption) return { coption: type(t.coption) };
  throw new Error(`Unsupported IDL type ${JSON.stringify(t)}`);
}
const field = (f) => ({ name: snake(f.name), ...(f.docs ? { docs: f.docs } : {}), type: type(f.type) });
function typeDef(name, t, docs) {
  if (t.kind === "struct") return { name, ...(docs ? { docs } : {}), type: { kind: "struct", fields: (t.fields ?? []).map(field) } };
  if (t.kind === "enum") {
    return {
      name,
      ...(docs ? { docs } : {}),
      type: {
        kind: "enum",
        variants: t.variants.map((v) => (v.fields ? { name: v.name, fields: v.fields.map((f) => (f.name ? field(f) : type(f))) } : { name: v.name })),
      },
    };
  }
  throw new Error(`Unsupported type kind ${t.kind} for ${name}`);
}
function account(a) {
  if (a.accounts) return { name: snake(a.name), accounts: a.accounts.map(account) };
  return {
    name: snake(a.name),
    ...(a.isMut ? { writable: true } : {}),
    ...(a.isSigner ? { signer: true } : {}),
    ...(a.isOptional ? { optional: true } : {}),
    ...(a.docs ? { docs: a.docs } : {}),
  };
}

let idl;
if (legacy.address && legacy.metadata?.spec) {
  idl = { ...legacy, address: programId };
} else {
  const types = [];
  for (const a of legacy.accounts ?? []) types.push(typeDef(a.name, a.type, a.docs));
  for (const e of legacy.events ?? []) types.push({ name: e.name, type: { kind: "struct", fields: e.fields.map(field) } });
  for (const t of legacy.types ?? []) types.push(typeDef(t.name, t.type, t.docs));
  idl = {
    address: programId,
    metadata: { name: snake(legacy.name), version: legacy.version, spec: "0.1.0", description: "Converted from the Solana Playground (legacy) IDL by scripts/idl-convert.mjs" },
    instructions: legacy.instructions.map((ix) => {
      const name = snake(ix.name);
      return { name, discriminator: disc(`global:${name}`), accounts: ix.accounts.map(account), args: ix.args.map(field) };
    }),
    accounts: (legacy.accounts ?? []).map((a) => ({ name: a.name, discriminator: disc(`account:${a.name}`) })),
    events: (legacy.events ?? []).map((e) => ({ name: e.name, discriminator: disc(`event:${e.name}`) })),
    errors: legacy.errors ?? [],
    types,
  };
}

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(idl, null, 2) + "\n");
console.log(`wrote ${out}: ${idl.instructions.length} instructions, ${idl.accounts?.length ?? 0} accounts, ${idl.events?.length ?? 0} events, ${idl.errors?.length ?? 0} errors`);
