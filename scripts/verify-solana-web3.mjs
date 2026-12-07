#!/usr/bin/env node
// Verify @solana/web3.js: getSlot + getTokenSupply for STONK. Prints only slot + decimals.
import { Connection, PublicKey } from '@solana/web3.js';

const STONK = '6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx';
const conn = new Connection('https://api.mainnet-beta.solana.com', 'confirmed');
const slot = await conn.getSlot();
const supply = await conn.getTokenSupply(new PublicKey(STONK));
console.log(JSON.stringify({ slot: Number(slot), stonkDecimals: supply.value.decimals, ok: true }));
