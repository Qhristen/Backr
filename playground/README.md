# Deploying the program with Solana Playground

The program in `programs/backr` targets Anchor 1.1.2. Solana Playground builds with an older Anchor
(0.29 at the time of writing), so [lib.rs](lib.rs) here is a generated single-file copy, with the
modules inlined and the few API differences applied. Don't edit it by hand. Edit `programs/backr/src`,
then run:

```
node scripts/playground.mjs
```

A program built on Playground is wire-compatible with the SDK: the instruction, account and event
discriminators are the same in both Anchor versions. Only the IDL file format differs, and
`scripts/idl-convert.mjs` converts it.

## Steps

1. Open https://beta.solpg.io and create a new **Anchor** project named `backr`.
2. Replace the whole contents of Playground's `src/lib.rs` with [lib.rs](lib.rs). No other files are needed.
3. Connect the Playground wallet (bottom left, "Not connected"). Keep the cluster on **devnet**.
   Fund it with `solana airdrop 2` in the Playground terminal, repeated if needed, or at
   https://faucet.solana.com. The deploy needs about 3–4 SOL.
4. Run `build`. Playground replaces the `declare_id!` address with the program's new id.
   - If the build fails on `init_if_needed`, Playground hasn't enabled that Anchor feature; send me the
     error and I'll restructure `claim_fill` so it isn't needed.
   - Any other compile error: send it as is.
5. Run `deploy`. Copy the **program id** that it prints (also shown in the `declare_id!` line).
6. Export the IDL from the build panel ("Export IDL") and save it, e.g. as `backr-playground-idl.json`.
7. Back in this repo:
   ```
   node scripts/idl-convert.mjs path/to/backr-playground-idl.json <PROGRAM_ID>
   ```
   This writes `packages/sdk/src/idl/backr.json`. Then:
   - set `PROGRAM_ID=<PROGRAM_ID>` in `.env`
   - put the same id in `declare_id!` in `programs/backr/src/lib.rs`, so the repo matches what's deployed
8. Run the bootstrap **right away**. `init_config` can be called by anyone until it has run once:
   ```
   pnpm --filter @backr/sdk build
   pnpm bootstrap:devnet
   ```
   Copy the `.env` lines it prints, set `CHAIN_MODE=solana`, and start the API.

The program's upgrade authority is the Playground wallet. Export its keypair from the wallet menu and
keep it safe if you want to redeploy the same program id later.
