// Live check: sign in to hosted Mergit as the bridge wallet and print the session.
import { privateKeyToAccount } from "viem/accounts";
import { loadConfig } from "../src/config.ts";
import { createMergitClient } from "../src/mergit-api.ts";

const cfg = loadConfig();
const m = createMergitClient({ api: cfg.mergit.api, appDomain: cfg.mergit.appDomain, account: privateKeyToAccount(cfg.keys.bridge.privateKey()) });
await m.login();
console.log("me", JSON.stringify(await m.me()));
