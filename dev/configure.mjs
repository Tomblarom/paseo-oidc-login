// Sets the plugin up for the dev environment:  node dev/configure.mjs [provider=keycloak]
import { configure, issuerFor } from "./client.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((arg) => arg.split("=")));
const saved = await configure(args.provider ? { issuer: issuerFor(args.provider) } : {});
console.log(`Set up with ${saved.issuer}`);
