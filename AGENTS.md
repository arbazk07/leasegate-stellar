# AGENTS.md — Quick Verification & Run Guide

## Environment Requirements
- **Node.js:** `>= 22.12` (tested on `v24.13.1`, `@stellar/stellar-sdk@17.4.0`)
- **Rust & Stellar CLI (optional unless rebuilding WASM):** `rustc` with `wasm32v1-none` target + `stellar-cli 30.0.1` (`soroban-sdk = "30.0.0"`, Protocol 30 "Bell")
- **Secrets needed:** None. The live Testnet console and CLI demo fund ephemeral Testnet keypairs automatically via Friendbot (`https://friendbot.stellar.org`).

## One-Command Live Demo (Interactive Web Console)
```bash
npm install
npm run dev
```
Open `http://localhost:4310` in your browser, click **1. Fund Ephemeral Testnet Actors**, create an escrowed mandate, run an authorized spend, and click **3b. Simulate Overspend Attack (25 XLM)** to watch Soroban Protocol 30 reject the overspend on-chain (`Error(Contract, #7): ExceedsPerTxCap`).

## One-Command CLI Agent Walkthrough (Live Stellar Testnet)
```bash
npm run demo
```
Prints live `stellar.expert/explorer/testnet/tx/...` links for `create_mandate`, `execute_spend`, on-chain overspend rejection, and `revoke_mandate`.

## Run Unit Tests
```bash
npm run test:api
cargo test
```
